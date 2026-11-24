// Package useritems keeps a person's own items, synced between their devices (P12): reminders,
// pinned notes and note templates. Every query is limited to the signed-in user in SQL
// (permission.Scope); another person's items answer like missing ones. The server checks each
// kind's shape; a reminder or pin names a note id but holds nothing from the note, so no note
// permission is involved (the app ignores items about notes it does not have).
package useritems

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/db"
	"note/api/internal/permission"
)

// Kinds.
const (
	KindReminder = "reminder"
	KindPin      = "pin"
	KindTemplate = "template"
)

// Limits.
const (
	MaxTemplateBody = 64 << 10
	MaxPage         = 500
)

var (
	// ErrInvalid means an unknown kind, a malformed id or data that does not fit the kind.
	ErrInvalid = errors.New("useritems: invalid item")
	// ErrBadCursor means a negative after.
	ErrBadCursor = errors.New("useritems: bad cursor")
)

var uuidShape = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// Item is one item; Data is null for a removed one.
type Item struct {
	Kind      string          `json:"kind"`
	ID        string          `json:"id"`
	Data      json.RawMessage `json:"data"`
	Deleted   bool            `json:"deleted"`
	Seq       int64           `json:"seq"`
	UpdatedAt time.Time       `json:"updated_at"`
}

// Page is the items changed after a cursor, oldest change first.
type Page struct {
	Items   []Item `json:"items"`
	Next    int64  `json:"next_after"`
	HasMore bool   `json:"has_more"`
}

// Service is the user items service.
type Service struct{ pool *pgxpool.Pool }

// New returns the service.
func New(pool *pgxpool.Pool) *Service { return &Service{pool: pool} }

type reminderData struct {
	NoteID string `json:"note_id"`
	At     int64  `json:"at"`
	Repeat string `json:"repeat"`
}

type pinData struct {
	At int64 `json:"at"`
}

type templateData struct {
	Name string `json:"name"`
	Body string `json:"body"`
}

func strict(raw json.RawMessage, v any) bool {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	return dec.Decode(v) == nil && !dec.More()
}

// check validates the kind, the id and the data; it returns the data to store, re-encoded.
func check(kind, id string, raw json.RawMessage) (string, []byte, error) {
	id = strings.ToLower(id)
	if !uuidShape.MatchString(id) {
		return "", nil, ErrInvalid
	}
	var v any
	switch kind {
	case KindReminder:
		var d reminderData
		if !strict(raw, &d) || !uuidShape.MatchString(strings.ToLower(d.NoteID)) || d.At <= 0 ||
			(d.Repeat != "none" && d.Repeat != "daily" && d.Repeat != "weekly") {
			return "", nil, ErrInvalid
		}
		d.NoteID = strings.ToLower(d.NoteID)
		v = d
	case KindPin:
		var d pinData
		if !strict(raw, &d) || d.At <= 0 {
			return "", nil, ErrInvalid
		}
		v = d
	case KindTemplate:
		var d templateData
		if !strict(raw, &d) {
			return "", nil, ErrInvalid
		}
		d.Name = strings.TrimSpace(d.Name)
		body, err := base64.StdEncoding.DecodeString(d.Body)
		if d.Name == "" || utf8.RuneCountInString(d.Name) > 200 || err != nil || len(body) == 0 || len(body) > MaxTemplateBody {
			return "", nil, ErrInvalid
		}
		v = d
	default:
		return "", nil, ErrInvalid
	}
	out, err := json.Marshal(v)
	return id, out, err
}

// lock serializes one person's writes, so sequence numbers become visible in order.
func lock(ctx context.Context, tx pgx.Tx, userID string) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('user_items:' || $1, 0))`, userID)
	return err
}

// Put stores (creates or replaces) an item.
func (s *Service) Put(ctx context.Context, scope permission.Scope, kind, id string, data json.RawMessage) (Item, error) {
	if !scope.Valid() {
		return Item{}, permission.ErrForbiddenOrMissing
	}
	id, clean, err := check(kind, id, data)
	if err != nil {
		return Item{}, err
	}
	var it Item
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx, scope.Actor()); err != nil {
			return err
		}
		return tx.QueryRow(ctx,
			`INSERT INTO user_items (user_id, kind, id, data, deleted, seq)
			 VALUES ($1::uuid, $2, $3::uuid, $4, false, nextval('user_items_seq'))
			 ON CONFLICT (user_id, kind, id) DO UPDATE
			   SET data = EXCLUDED.data, deleted = false, seq = EXCLUDED.seq, updated_at = now()
			 RETURNING kind, id::text, data, deleted, seq, updated_at`,
			scope.Actor(), kind, id, clean).Scan(&it.Kind, &it.ID, &it.Data, &it.Deleted, &it.Seq, &it.UpdatedAt)
	})
	it.UpdatedAt = it.UpdatedAt.UTC()
	return it, err
}

// Delete removes an item (kept as a removal for the other devices). Removing a missing item is
// not an error.
func (s *Service) Delete(ctx context.Context, scope permission.Scope, kind, id string) error {
	if !scope.Valid() {
		return permission.ErrForbiddenOrMissing
	}
	id = strings.ToLower(id)
	if !uuidShape.MatchString(id) || (kind != KindReminder && kind != KindPin && kind != KindTemplate) {
		return ErrInvalid
	}
	return db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lock(ctx, tx, scope.Actor()); err != nil {
			return err
		}
		_, err := tx.Exec(ctx,
			`UPDATE user_items SET data = NULL, deleted = true, seq = nextval('user_items_seq'), updated_at = now()
			 WHERE user_id = $1::uuid AND kind = $2 AND id = $3::uuid AND NOT deleted`,
			scope.Actor(), kind, id)
		return err
	})
}

// List returns the caller's items changed after the cursor (0: everything).
func (s *Service) List(ctx context.Context, scope permission.Scope, after int64, limit int) (Page, error) {
	if !scope.Valid() {
		return Page{}, permission.ErrForbiddenOrMissing
	}
	if after < 0 {
		return Page{}, ErrBadCursor
	}
	if limit <= 0 || limit > MaxPage {
		limit = MaxPage
	}
	rows, err := s.pool.Query(ctx,
		`SELECT kind, id::text, data, deleted, seq, updated_at FROM user_items
		 WHERE user_id = $1::uuid AND seq > $2 ORDER BY seq LIMIT $3`,
		scope.Actor(), after, limit+1)
	if err != nil {
		return Page{}, err
	}
	defer rows.Close()
	page := Page{Items: []Item{}, Next: after}
	for rows.Next() {
		var it Item
		if err := rows.Scan(&it.Kind, &it.ID, &it.Data, &it.Deleted, &it.Seq, &it.UpdatedAt); err != nil {
			return Page{}, err
		}
		if len(page.Items) == limit {
			page.HasMore = true
			break
		}
		it.UpdatedAt = it.UpdatedAt.UTC()
		page.Items = append(page.Items, it)
		page.Next = it.Seq
	}
	return page, rows.Err()
}
