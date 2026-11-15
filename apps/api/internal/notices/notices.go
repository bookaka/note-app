// Package notices lists a user's in-app notices and marks them read. A notice belongs to one user;
// every query filters by the signed-in user in SQL (permission.Scope), so another user's notice
// answers exactly like a missing one. Payloads hold ids and short codes, never note text.
package notices

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/permission"
)

// ErrBadCursor means the after cursor is not one this service issued.
var ErrBadCursor = errors.New("notices: bad cursor")

// Notice is one notice.
type Notice struct {
	ID        string          `json:"id"`
	Kind      string          `json:"kind"`
	NoteID    *string         `json:"note_id"`
	Payload   json.RawMessage `json:"payload"`
	CreatedAt time.Time       `json:"created_at"`
	ReadAt    *time.Time      `json:"read_at"`
}

// Page is one page of notices, newest first.
type Page struct {
	Items     []Notice `json:"items"`
	NextAfter *string  `json:"next_after"`
}

// Service is the notices service.
type Service struct{ pool *pgxpool.Pool }

// New returns the service.
func New(pool *pgxpool.Pool) *Service { return &Service{pool: pool} }

var uuidShape = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// cursor encodes the position after a notice: its creation time and id.
func cursor(n Notice) string {
	return base64.RawURLEncoding.EncodeToString([]byte(strconv.FormatInt(n.CreatedAt.UnixMicro(), 10) + "," + n.ID))
}

func parseCursor(s string) (time.Time, string, error) {
	raw, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return time.Time{}, "", ErrBadCursor
	}
	micros, id, ok := strings.Cut(string(raw), ",")
	n, err := strconv.ParseInt(micros, 10, 64)
	if !ok || err != nil || !uuidShape.MatchString(id) {
		return time.Time{}, "", ErrBadCursor
	}
	return time.UnixMicro(n), id, nil
}

// List returns the scope's notices, newest first, optionally only the unread ones.
func (s *Service) List(ctx context.Context, scope permission.Scope, unread bool, limit int, after string) (Page, error) {
	if !scope.Valid() {
		return Page{}, permission.ErrForbiddenOrMissing
	}
	if limit < 1 || limit > 200 {
		return Page{}, ErrBadCursor
	}
	// Start after the newest possible notice: a far-future time and the largest id.
	at, id := time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC), "ffffffff-ffff-ffff-ffff-ffffffffffff"
	if after != "" {
		var err error
		if at, id, err = parseCursor(after); err != nil {
			return Page{}, err
		}
	}
	rows, err := s.pool.Query(ctx,
		`SELECT id::text, kind, note_id::text, payload, created_at, read_at FROM notices
		 WHERE user_id = $1::uuid AND ($2::bool = false OR read_at IS NULL)
		   AND (created_at, id) < ($3, $4::uuid)
		 ORDER BY created_at DESC, id DESC LIMIT $5`,
		scope.Actor(), unread, at, id, limit+1)
	if err != nil {
		return Page{}, err
	}
	defer rows.Close()
	page := Page{Items: []Notice{}}
	for rows.Next() {
		var n Notice
		var payload []byte
		if err := rows.Scan(&n.ID, &n.Kind, &n.NoteID, &payload, &n.CreatedAt, &n.ReadAt); err != nil {
			return Page{}, err
		}
		n.Payload = payload
		// The driver gives times in the process's zone; every answer carries UTC ("Z").
		n.CreatedAt = n.CreatedAt.UTC()
		if n.ReadAt != nil {
			readAt := n.ReadAt.UTC()
			n.ReadAt = &readAt
		}
		page.Items = append(page.Items, n)
	}
	if err := rows.Err(); err != nil {
		return Page{}, err
	}
	if len(page.Items) > limit {
		page.Items = page.Items[:limit]
		next := cursor(page.Items[limit-1])
		page.NextAfter = &next
	}
	return page, nil
}

// MarkRead marks one of the scope's notices read (marking it again changes nothing). Another
// user's notice, a missing one and a malformed id all give permission.ErrForbiddenOrMissing.
func (s *Service) MarkRead(ctx context.Context, scope permission.Scope, noticeID string) error {
	if !scope.Valid() {
		return permission.ErrForbiddenOrMissing
	}
	id := strings.ToLower(noticeID)
	if !uuidShape.MatchString(id) {
		return permission.ErrForbiddenOrMissing
	}
	tag, err := s.pool.Exec(ctx,
		`UPDATE notices SET read_at = coalesce(read_at, now()) WHERE id = $1::uuid AND user_id = $2::uuid`, id, scope.Actor())
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return permission.ErrForbiddenOrMissing
	}
	return nil
}
