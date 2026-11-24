// Package comments keeps comments on notes (P11). Every path goes through the permission module:
// reading and writing comments needs Read on the note (whoever can read a note may discuss it);
// removing one needs to be its author or the note's owner. A mention notifies a person only when
// that person can read the note too; any other mention is dropped without a word, so a comment
// cannot reveal or reach people outside the note.
package comments

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/changelog"
	"note/api/internal/db"
	"note/api/internal/permission"
)

// Limits.
const (
	MaxBody     = 2000
	MaxMentions = 10
	MaxListed   = 500
)

var uuidShape = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// NoticeMentioned is the notice kind of a mention.
const NoticeMentioned = "mentioned"

var (
	// ErrInvalid means an empty or too long comment, or too many mentions.
	ErrInvalid = errors.New("comments: invalid comment")
	// ErrNotFound means no such comment on this note (or it was removed).
	ErrNotFound = errors.New("comments: not found")
	// ErrNotAllowed means the caller may not remove this comment.
	ErrNotAllowed = errors.New("comments: not allowed")
)

// Person is someone who can be mentioned or who wrote a comment.
type Person struct {
	UserID string `json:"user_id"`
	Email  string `json:"email"`
}

// Comment is one comment. A removed comment has no body and Removed set.
type Comment struct {
	ID        string    `json:"id"`
	Author    *Person   `json:"author"`
	Body      *string   `json:"body"`
	CreatedAt time.Time `json:"created_at"`
	Removed   bool      `json:"removed"`
}

// Service is the comments service.
type Service struct {
	pool  *pgxpool.Pool
	authz *permission.Authorizer
}

// New returns the service.
func New(pool *pgxpool.Pool, authz *permission.Authorizer) *Service {
	return &Service{pool: pool, authz: authz}
}

// List returns the note's comments, oldest first (the newest MaxListed).
func (s *Service) List(ctx context.Context, scope permission.Scope, noteID string) ([]Comment, error) {
	var out []Comment
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Read)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx,
			`SELECT * FROM (
			   SELECT c.id::text, c.author_id::text, u.email::text, c.body, c.created_at
			   FROM note_comments c LEFT JOIN users u ON u.id = c.author_id
			   WHERE c.note_id = $1::uuid ORDER BY c.created_at DESC, c.id DESC LIMIT $2
			 ) x ORDER BY created_at, id`, g.NoteID(), MaxListed)
		if err != nil {
			return err
		}
		defer rows.Close()
		out = []Comment{}
		for rows.Next() {
			var c Comment
			var authorID, email *string
			if err := rows.Scan(&c.ID, &authorID, &email, &c.Body, &c.CreatedAt); err != nil {
				return err
			}
			if authorID != nil {
				c.Author = &Person{UserID: *authorID, Email: deref(email)}
			}
			c.CreatedAt = c.CreatedAt.UTC()
			c.Removed = c.Body == nil
			out = append(out, c)
		}
		return rows.Err()
	})
	return out, err
}

// People returns who can read the note now (its owner and its valid shares): the people a comment
// may mention. Every candidate is checked with the permission module.
func (s *Service) People(ctx context.Context, scope permission.Scope, noteID string) ([]Person, error) {
	var out []Person
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Read)
		if err != nil {
			return err
		}
		out, err = s.readers(ctx, tx, g)
		return err
	})
	return out, err
}

func (s *Service) readers(ctx context.Context, tx pgx.Tx, g permission.Granted) ([]Person, error) {
	rows, err := tx.Query(ctx,
		`SELECT u.id::text, u.email::text FROM users u
		 WHERE u.id = $2::uuid OR u.id IN (SELECT recipient_id FROM shares WHERE note_id = $1::uuid)
		 ORDER BY lower(u.email::text), u.id`, g.NoteID(), g.Owner())
	if err != nil {
		return nil, err
	}
	var candidates []Person
	for rows.Next() {
		var p Person
		if err := rows.Scan(&p.UserID, &p.Email); err != nil {
			rows.Close()
			return nil, err
		}
		candidates = append(candidates, p)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := []Person{}
	for _, p := range candidates {
		if _, err := s.authz.Authorize(ctx, tx, p.UserID, g.NoteID(), permission.Read); err == nil {
			out = append(out, p)
		} else if !denied(err) {
			return nil, err
		}
	}
	return out, nil
}

func denied(err error) bool {
	return errors.Is(err, permission.ErrForbiddenOrMissing) || errors.Is(err, permission.ErrDeleted) || errors.Is(err, permission.ErrPurged)
}

// Add writes a comment and notifies the mentioned people who can read the note (never the author).
func (s *Service) Add(ctx context.Context, scope permission.Scope, noteID, body string, mentions []string) (Comment, error) {
	body = strings.TrimSpace(body)
	if body == "" || utf8.RuneCountInString(body) > MaxBody || len(mentions) > MaxMentions || !utf8.ValidString(body) {
		return Comment{}, ErrInvalid
	}
	var out Comment
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Read)
		if err != nil {
			return err
		}
		var email string
		if err := tx.QueryRow(ctx,
			`INSERT INTO note_comments (note_id, author_id, body) VALUES ($1::uuid, $2::uuid, $3)
			 RETURNING id::text, created_at, (SELECT email::text FROM users WHERE id = $2::uuid)`,
			g.NoteID(), g.Actor(), body).Scan(&out.ID, &out.CreatedAt, &email); err != nil {
			return err
		}
		out.Author = &Person{UserID: g.Actor(), Email: email}
		out.Body = &body
		out.CreatedAt = out.CreatedAt.UTC()

		readers, err := s.readers(ctx, tx, g)
		if err != nil {
			return err
		}
		can := map[string]bool{}
		for _, r := range readers {
			can[r.UserID] = true
		}
		done := map[string]bool{g.Actor(): true}
		payload, _ := json.Marshal(map[string]string{"comment_id": out.ID, "author_id": g.Actor()})
		for _, m := range mentions {
			m = strings.ToLower(strings.TrimSpace(m))
			if done[m] || !can[m] {
				continue
			}
			done[m] = true
			if _, err := tx.Exec(ctx,
				`INSERT INTO notices (user_id, kind, note_id, payload) VALUES ($1::uuid, $2, $3::uuid, $4)`,
				m, NoticeMentioned, g.NoteID(), payload); err != nil {
				return err
			}
			if _, err := changelog.Append(ctx, tx, m, g.NoteID(), changelog.KindNotice, g.Version()); err != nil {
				return err
			}
		}
		return nil
	})
	return out, err
}

// Remove clears a comment's text. Its author or the note's owner may do it; the note must be
// readable by the caller.
func (s *Service) Remove(ctx context.Context, scope permission.Scope, noteID, commentID string) error {
	commentID = strings.ToLower(commentID)
	if !uuidShape.MatchString(commentID) {
		return ErrNotFound
	}
	return db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Read)
		if err != nil {
			return err
		}
		var author *string
		err = tx.QueryRow(ctx,
			`SELECT author_id::text FROM note_comments
			 WHERE id = $1::uuid AND note_id = $2::uuid AND deleted_at IS NULL FOR UPDATE`,
			commentID, g.NoteID()).Scan(&author)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if g.Owner() != g.Actor() && (author == nil || *author != g.Actor()) {
			return ErrNotAllowed
		}
		_, err = tx.Exec(ctx,
			`UPDATE note_comments SET body = NULL, deleted_at = now() WHERE id = $1::uuid`, commentID)
		return err
	})
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
