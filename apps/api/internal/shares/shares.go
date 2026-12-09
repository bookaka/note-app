// Package shares holds per-note shares (P4, BR2, BR3, BR16). The owner shares a live note with a
// member of a team they both belong to; the recipient may read and write it (the permission module
// decides that, see permission.decide). A share ends when the owner revokes it, the recipient
// leaves it, either of them leaves or is removed from the share's team, the team is deleted, or the
// note is purged. Every end writes a 'revoked' feed row for the recipient and tells the live hub.
//
// Locks: the team first (when a team is involved), then the notes in id order, each with the
// permission module's note lock. A note's writers take only the note lock, so a recipient's write
// and the end of their share serialize on it and the feed rows come in a consistent order.
package shares

import (
	"context"
	"errors"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/audit"
	"note/api/internal/changelog"
	"note/api/internal/db"
	"note/api/internal/permission"
)

// ErrUnavailable means the share cannot be made: the recipient is the owner, or the two are not
// both members of the team.
var ErrUnavailable = errors.New("shares: that person cannot get this note through that team")

// Share is one share of a note.
type Share struct {
	NoteID         string    `json:"note_id"`
	RecipientID    string    `json:"recipient_id"`
	RecipientEmail string    `json:"recipient_email"`
	TeamID         string    `json:"team_id"`
	TeamName       string    `json:"team_name"`
	CreatedAt      time.Time `json:"created_at"`
}

// Ended is one share that ended (for the live hub, after commit).
type Ended struct{ NoteID, RecipientID string }

// Notifier is told about ended shares after commit (the live hub).
type Notifier interface {
	NoteRevoked(noteID, userID string)
}

// Service is the shares service.
type Service struct {
	pool     *pgxpool.Pool
	authz    *permission.Authorizer
	audit    *audit.Logger
	notifier Notifier
}

// New returns the service. auditLog may be nil.
func New(pool *pgxpool.Pool, authz *permission.Authorizer, auditLog *audit.Logger) *Service {
	return &Service{pool: pool, authz: authz, audit: auditLog}
}

// SetNotifier sets who is told about ended shares (wiring).
func (s *Service) SetNotifier(n Notifier) { s.notifier = n }

// Notify tells the notifier about ended shares (call after commit).
func (s *Service) Notify(ended []Ended) {
	if s.notifier == nil {
		return
	}
	for _, e := range ended {
		s.notifier.NoteRevoked(e.NoteID, e.RecipientID)
	}
}

var uuidShape = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func normalizeID(id string) (string, bool) {
	id = strings.ToLower(id)
	return id, uuidShape.MatchString(id)
}

const shareColumns = `sh.note_id::text, sh.recipient_id::text, u.email::text, sh.team_id::text, t.name, sh.created_at`

func scanShares(rows pgx.Rows) ([]Share, error) {
	defer rows.Close()
	out := []Share{}
	for rows.Next() {
		var sh Share
		if err := rows.Scan(&sh.NoteID, &sh.RecipientID, &sh.RecipientEmail, &sh.TeamID, &sh.TeamName, &sh.CreatedAt); err != nil {
			return nil, err
		}
		sh.CreatedAt = sh.CreatedAt.UTC()
		out = append(out, sh)
	}
	return out, rows.Err()
}

// List returns the note's shares (owner only).
func (s *Service) List(ctx context.Context, scope permission.Scope, noteID string) ([]Share, error) {
	var out []Share
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Share)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx,
			`SELECT `+shareColumns+` FROM shares sh JOIN users u ON u.id = sh.recipient_id JOIN teams t ON t.id = sh.team_id
			 WHERE sh.note_id = $1::uuid ORDER BY lower(u.email::text), sh.recipient_id`, g.NoteID())
		if err != nil {
			return err
		}
		out, err = scanShares(rows)
		return err
	})
	return out, err
}

// Add shares the caller's live note with recipient through team. Both must be members of the team.
// A share that already exists is answered as it is (created=false); its team is not changed.
func (s *Service) Add(ctx context.Context, scope permission.Scope, noteID, recipientID, teamID string) (sh Share, created bool, err error) {
	recipient, ok := normalizeID(recipientID)
	if !ok || !scope.Valid() {
		return Share{}, false, ErrUnavailable
	}
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		// The team first (the caller must be a member; this also serializes with membership
		// changes of the team), then the note.
		tg, err := s.authz.AuthorizeTeam(ctx, tx, scope.Actor(), teamID, permission.TeamView)
		if errors.Is(err, permission.ErrForbiddenOrMissing) {
			return ErrUnavailable
		}
		if err != nil {
			return err
		}
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Share)
		if err != nil {
			return err
		}
		if recipient == g.Owner() {
			return ErrUnavailable
		}
		var member bool
		if err := tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM team_members m JOIN users u ON u.id = m.user_id
			   WHERE m.team_id = $1::uuid AND m.user_id = $2::uuid AND u.disabled_at IS NULL)`,
			tg.TeamID(), recipient).Scan(&member); err != nil {
			return err
		}
		if !member {
			return ErrUnavailable
		}
		tag, err := tx.Exec(ctx,
			`INSERT INTO shares (note_id, recipient_id, team_id, shared_by) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid)
			 ON CONFLICT (note_id, recipient_id) DO NOTHING`, g.NoteID(), recipient, tg.TeamID(), scope.Actor())
		if err != nil {
			return err
		}
		created = tag.RowsAffected() == 1
		if created {
			// The recipient's devices learn about the note from their feed (S6).
			if _, err := changelog.Append(ctx, tx, recipient, g.NoteID(), changelog.KindUpsert, g.Version()); err != nil {
				return err
			}
		}
		return tx.QueryRow(ctx,
			`SELECT `+shareColumns+` FROM shares sh JOIN users u ON u.id = sh.recipient_id JOIN teams t ON t.id = sh.team_id
			 WHERE sh.note_id = $1::uuid AND sh.recipient_id = $2::uuid`, g.NoteID(), recipient).
			Scan(&sh.NoteID, &sh.RecipientID, &sh.RecipientEmail, &sh.TeamID, &sh.TeamName, &sh.CreatedAt)
	})
	if err != nil {
		return Share{}, false, err
	}
	sh.CreatedAt = sh.CreatedAt.UTC()
	if created {
		s.audit.Event("share_created", map[string]string{"user_id": scope.Actor(), "note_id": sh.NoteID, "target_user_id": recipient, "team_id": sh.TeamID})
	}
	return sh, created, nil
}

// Remove ends one share: the owner revokes it, or the recipient leaves it (recipientID is the
// caller). A share that does not exist is permission.ErrForbiddenOrMissing.
func (s *Service) Remove(ctx context.Context, scope permission.Scope, noteID, recipientID string) error {
	recipient, ok := normalizeID(recipientID)
	if !ok || !scope.Valid() {
		return permission.ErrForbiddenOrMissing
	}
	leaving := recipient == scope.Actor()
	action := permission.Share
	if leaving {
		action = permission.Read // a recipient may leave whatever they may read
	}
	var note string
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, action)
		if err != nil {
			return err
		}
		if leaving && !g.Shared() {
			return permission.ErrForbiddenOrMissing // the owner has no share of their own note
		}
		note = g.NoteID()
		ended, err := endLocked(ctx, tx, note, recipient, g.Version())
		if err != nil {
			return err
		}
		if !ended {
			return permission.ErrForbiddenOrMissing
		}
		return nil
	})
	if err != nil {
		return err
	}
	name := "share_revoked"
	if leaving {
		name = "share_left"
	}
	s.audit.Event(name, map[string]string{"user_id": scope.Actor(), "note_id": note, "target_user_id": recipient})
	s.Notify([]Ended{{NoteID: note, RecipientID: recipient}})
	return nil
}

// endLocked deletes one share and writes the recipient's 'revoked' row; the caller holds the note
// lock. It reports whether a share existed.
func endLocked(ctx context.Context, tx pgx.Tx, note, recipient string, version int64) (bool, error) {
	tag, err := tx.Exec(ctx, `DELETE FROM shares WHERE note_id = $1::uuid AND recipient_id = $2::uuid`, note, recipient)
	if err != nil || tag.RowsAffected() == 0 {
		return false, err
	}
	_, err = changelog.Append(ctx, tx, recipient, note, changelog.KindRevoked, version)
	return err == nil, err
}

// Affected is a share that would end if a member left a team (the removal preview, S10).
type Affected struct {
	NoteID         string  `json:"note_id"`
	OwnerEmail     string  `json:"owner_email"`
	RecipientEmail string  `json:"recipient_email"`
	Title          *string `json:"title"`
}

type pair struct{ note, recipient string }

// throughTeam lists the shares through team that involve user as owner or recipient (or every
// share of the team when user is ""), in note id order.
func throughTeam(ctx context.Context, q pgx.Tx, team, user string) ([]pair, error) {
	rows, err := q.Query(ctx,
		`SELECT sh.note_id::text, sh.recipient_id::text FROM shares sh JOIN notes n ON n.id = sh.note_id
		 WHERE sh.team_id = $1::uuid AND ($2 = '' OR sh.recipient_id::text = $2 OR n.owner_id::text = $2)
		 ORDER BY sh.note_id, sh.recipient_id`, team, user)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []pair
	for rows.Next() {
		var p pair
		if err := rows.Scan(&p.note, &p.recipient); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// EndThroughTeamTx ends, inside the caller's transaction, the shares that came through the team the
// caller has locked (g): those involving user in either direction (BR16), or all of them when user
// is "" (team deletion). Each note is locked with the background-job grant, in id order. It returns
// what ended; call Notify after commit.
func (s *Service) EndThroughTeamTx(ctx context.Context, tx pgx.Tx, g permission.TeamGranted, user string) ([]Ended, error) {
	if !g.Valid() || !g.HeldBy(tx) || g.Is(permission.TeamView) {
		return nil, permission.ErrForbiddenOrMissing
	}
	list, err := throughTeam(ctx, tx, g.TeamID(), user)
	if err != nil {
		return nil, err
	}
	sort.Slice(list, func(i, j int) bool { return list[i].note < list[j].note })
	var ended []Ended
	for _, p := range list {
		ng, err := s.authz.Maintain(ctx, tx, p.note)
		if errors.Is(err, permission.ErrPurged) || errors.Is(err, permission.ErrForbiddenOrMissing) {
			continue
		}
		if err != nil {
			return nil, err
		}
		ok, err := endLocked(ctx, tx, ng.NoteID(), p.recipient, ng.Version())
		if err != nil {
			return nil, err
		}
		if ok {
			ended = append(ended, Ended{NoteID: ng.NoteID(), RecipientID: p.recipient})
		}
	}
	return ended, nil
}

// Preview lists the shares that would end if user left the team (S10). The caller must be an
// owner of the team, or user themself. Titles are given only for notes the caller owns or
// receives.
func (s *Service) Preview(ctx context.Context, scope permission.Scope, teamID, userID string) ([]Affected, error) {
	user, ok := normalizeID(userID)
	if !ok || !scope.Valid() {
		return nil, permission.ErrForbiddenOrMissing
	}
	action := permission.TeamManage
	if user == scope.Actor() {
		action = permission.TeamLeave
	}
	var out []Affected
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.AuthorizeTeam(ctx, tx, scope.Actor(), teamID, action)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx,
			`SELECT sh.note_id::text, ou.email::text, ru.email::text,
			        CASE WHEN n.owner_id = $3::uuid OR sh.recipient_id = $3::uuid THEN n.title END
			 FROM shares sh JOIN notes n ON n.id = sh.note_id
			 JOIN users ou ON ou.id = n.owner_id JOIN users ru ON ru.id = sh.recipient_id
			 WHERE sh.team_id = $1::uuid AND (sh.recipient_id = $2::uuid OR n.owner_id = $2::uuid)
			 ORDER BY sh.created_at, sh.note_id, sh.recipient_id`, g.TeamID(), user, scope.Actor())
		if err != nil {
			return err
		}
		defer rows.Close()
		out = []Affected{}
		for rows.Next() {
			var a Affected
			if err := rows.Scan(&a.NoteID, &a.OwnerEmail, &a.RecipientEmail, &a.Title); err != nil {
				return err
			}
			out = append(out, a)
		}
		return rows.Err()
	})
	return out, err
}
