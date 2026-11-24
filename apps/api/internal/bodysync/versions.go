package bodysync

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"note/api/internal/db"

	"note/api/internal/permission"
	"note/api/internal/yjs"
)

// Version history (P10, design H1-H3).
const (
	// SessionGap is the pause that ends an editing session.
	SessionGap = "10 minutes"
	// MaxVersions is how many versions are kept per note (the newest).
	MaxVersions = 50
	// previewChars is the length of a version's text preview.
	previewChars = 200
	// docFragment is the editor's Yjs fragment.
	docFragment = "content"
)

// rollSession records the editor of an update in the note's editing session. When the last update
// came 10 minutes or more ago, the body as it was (before this update) is saved first as a version
// of the session that ended, and a new session starts. It runs under the note's write grant, before
// the update is stored.
func rollSession(ctx context.Context, tx pgx.Tx, engine yjs.Engine, g permission.Granted) error {
	if !g.Is(permission.Write) || !g.HeldBy(tx) {
		return permission.ErrForbiddenOrMissing
	}
	var ended bool
	var started, last any
	var authors []string
	err := tx.QueryRow(ctx,
		`SELECT started_at, last_at, authors::text[], last_at < now() - $2::interval
		 FROM note_edit_sessions WHERE note_id = $1::uuid`, g.NoteID(), SessionGap).Scan(&started, &last, &authors, &ended)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		_, err = tx.Exec(ctx,
			`INSERT INTO note_edit_sessions (note_id, started_at, last_at, authors) VALUES ($1::uuid, now(), now(), ARRAY[$2::uuid])`,
			g.NoteID(), g.Actor())
		return err
	case err != nil:
		return err
	}
	if !ended {
		_, err = tx.Exec(ctx,
			`UPDATE note_edit_sessions SET last_at = now(),
			   authors = CASE WHEN $2::uuid = ANY(authors) THEN authors ELSE authors || $2::uuid END
			 WHERE note_id = $1::uuid`, g.NoteID(), g.Actor())
		return err
	}
	if err := saveVersion(ctx, tx, engine, g.NoteID()); err != nil {
		return err
	}
	_, err = tx.Exec(ctx,
		`UPDATE note_edit_sessions SET started_at = now(), last_at = now(), authors = ARRAY[$2::uuid] WHERE note_id = $1::uuid`,
		g.NoteID(), g.Actor())
	return err
}

// saveVersion stores the note's current body as the version of its session, then keeps only the
// newest MaxVersions. An empty body saves nothing. The caller holds the note's write lock.
func saveVersion(ctx context.Context, tx pgx.Tx, engine yjs.Engine, noteID string) error {
	var st State
	err := tx.QueryRow(ctx, `SELECT data, upto_update_id FROM yjs_snapshots WHERE note_id = $1::uuid`, noteID).Scan(&st.Snapshot, &st.Head)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	rows, err := tx.Query(ctx, `SELECT data FROM yjs_updates WHERE note_id = $1::uuid ORDER BY id`, noteID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var d []byte
		if err := rows.Scan(&d); err != nil {
			rows.Close()
			return err
		}
		st.Updates = append(st.Updates, d)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	parts := st.Parts()
	if len(parts) == 0 {
		return nil
	}
	merged, err := engine.Merge(parts)
	if err != nil || len(merged) == 0 || len(merged) > MaxDocBytes {
		return nil // a body the engine cannot merge is not versioned; editing goes on
	}
	text, _ := engine.PlainText(merged, docFragment)
	if _, err := tx.Exec(ctx,
		`INSERT INTO note_versions (note_id, data, bytes, preview, authors, started_at, ended_at)
		 SELECT $1::uuid, $2, $3, $4, authors, least(started_at, last_at), last_at FROM note_edit_sessions WHERE note_id = $1::uuid`,
		noteID, merged, len(merged), preview(text)); err != nil {
		return err
	}
	_, err = tx.Exec(ctx,
		`DELETE FROM note_versions WHERE note_id = $1::uuid AND id NOT IN (
		   SELECT id FROM note_versions WHERE note_id = $1::uuid ORDER BY id DESC LIMIT $2)`, noteID, MaxVersions)
	return err
}

func preview(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	if utf8.RuneCountInString(text) <= previewChars {
		return text
	}
	r := []rune(text)
	return string(r[:previewChars]) + "…"
}

// Version is one saved version of a note's body (without its bytes).
type Version struct {
	ID        int64     `json:"id"`
	StartedAt time.Time `json:"started_at"`
	EndedAt   time.Time `json:"ended_at"`
	Preview   string    `json:"preview"`
	Bytes     int       `json:"bytes"`
	Authors   []Author  `json:"authors"`
}

// Author is someone who edited during a version's session.
type Author struct {
	UserID string `json:"user_id"`
	Email  string `json:"email"`
}

// ListVersions returns the note's versions, newest first (Read permission).
func (s *Service) ListVersions(ctx context.Context, scope permission.Scope, noteID string) ([]Version, error) {
	var out []Version
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Read)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx,
			`SELECT v.id, v.started_at, v.ended_at, v.preview, v.bytes,
			        coalesce(array_agg(a.id::text ORDER BY a.email) FILTER (WHERE a.id IS NOT NULL), '{}'),
			        coalesce(array_agg(a.email::text ORDER BY a.email) FILTER (WHERE a.id IS NOT NULL), '{}')
			 FROM note_versions v LEFT JOIN users a ON a.id = ANY(v.authors)
			 WHERE v.note_id = $1::uuid
			 GROUP BY v.id ORDER BY v.id DESC`, g.NoteID())
		if err != nil {
			return err
		}
		defer rows.Close()
		out = []Version{}
		for rows.Next() {
			var v Version
			var ids, emails []string
			if err := rows.Scan(&v.ID, &v.StartedAt, &v.EndedAt, &v.Preview, &v.Bytes, &ids, &emails); err != nil {
				return err
			}
			v.StartedAt, v.EndedAt = v.StartedAt.UTC(), v.EndedAt.UTC()
			v.Authors = make([]Author, len(ids))
			for i := range ids {
				v.Authors[i] = Author{UserID: ids[i], Email: emails[i]}
			}
			out = append(out, v)
		}
		return rows.Err()
	})
	return out, err
}

// GetVersion returns one version's Yjs state (Read permission on its note).
func (s *Service) GetVersion(ctx context.Context, scope permission.Scope, noteID string, id int64) ([]byte, error) {
	var data []byte
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Read)
		if err != nil {
			return err
		}
		err = tx.QueryRow(ctx, `SELECT data FROM note_versions WHERE note_id = $1::uuid AND id = $2`, g.NoteID(), id).Scan(&data)
		if errors.Is(err, pgx.ErrNoRows) {
			return permission.ErrForbiddenOrMissing
		}
		return err
	})
	return data, err
}

// PruneVersions deletes versions older than 90 days (the purge job, H3).
func PruneVersions(ctx context.Context, q interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}) (int64, error) {
	tag, err := q.Exec(ctx, `DELETE FROM note_versions WHERE ended_at < now() - interval '90 days'`)
	return tag.RowsAffected(), err
}
