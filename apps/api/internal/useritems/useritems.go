// Package useritems keeps a person's own items, synced between their devices (P12): reminders,
// pinned notes, note templates, tasks and the days repeating ones were done, and more (see the kinds). Every query is limited to the signed-in user in SQL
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
	KindTask     = "task"
	KindPage     = "page"
	KindStyle    = "style"
	KindDone     = "done"
)

var kinds = map[string]bool{
	KindReminder: true, KindPin: true, KindTemplate: true, KindTask: true, KindPage: true, KindStyle: true, KindDone: true,
}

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

// styleData is the colour and the icon of a note or a folder (item id = its id). Either may be
// empty, but not both (a style that says nothing is a removed item).
type styleData struct {
	Color string `json:"color"`
	Icon  string `json:"icon"`
}

var styleColors = map[string]bool{
	"": true, "red": true, "orange": true, "yellow": true, "green": true,
	"teal": true, "blue": true, "purple": true, "pink": true, "gray": true,
}

// pageData nests a note (the item id) under another note.
type pageData struct {
	Parent string `json:"parent"`
}

// doneData says a repeating task was completed on a day.
type doneData struct {
	Task string `json:"task"`
	Day  string `json:"day"`
}

// doneID is the id of the item for a task and a day: the task's id with its last eight digits
// replaced by the day (YYYYMMDD). Every device makes the same id, so a day ticked on two of them is
// one item, and unticking it anywhere removes it everywhere.
func doneID(task, day string) string {
	return task[:len(task)-8] + strings.ReplaceAll(day, "-", "")
}

type pinData struct {
	At int64 `json:"at"`
}

// taskData is a task (P14). Days are "YYYY-MM-DD" and times are minutes since local midnight, so a
// task keeps its time when a phone changes time zone.
type taskData struct {
	Title     string  `json:"title"`
	Day       *string `json:"day"`
	Start     *int    `json:"start"`
	End       *int    `json:"end"`
	Remind    *int    `json:"remind"`
	Repeat    string  `json:"repeat"`
	List      string  `json:"list"`
	Priority  bool    `json:"priority"`
	DoneDay   *string `json:"done_day"`
	NoteID    *string `json:"note_id"`
	ItemKey   *string `json:"item_key"`
	Parent    *string `json:"parent"`
	Order     *int    `json:"order"`
	CreatedAt int64   `json:"created_at"`
}

var itemKeyShape = regexp.MustCompile(`^\d{1,12}:\d{1,12}$`)

func validDay(s *string) bool {
	if s == nil {
		return true
	}
	t, err := time.Parse("2006-01-02", *s)
	return err == nil && t.Format("2006-01-02") == *s
}

func minuteOK(m *int) bool { return m == nil || (*m >= 0 && *m <= 1439) }

// check validates a task the way the app does: a time needs a day, an end needs a start and comes
// after it, a reminder needs a start, and a checklist item link needs its note (a task may point at a note alone).
func (d taskData) check() bool {
	title := strings.TrimSpace(d.Title)
	if title == "" || utf8.RuneCountInString(title) > 300 || utf8.RuneCountInString(d.List) > 60 || d.CreatedAt <= 0 {
		return false
	}
	if d.Repeat != "none" && d.Repeat != "daily" && d.Repeat != "weekdays" && d.Repeat != "weekly" && d.Repeat != "monthly" {
		return false
	}
	if !validDay(d.Day) || !validDay(d.DoneDay) || !minuteOK(d.Start) || !minuteOK(d.End) {
		return false
	}
	if d.End != nil && (d.Start == nil || *d.End <= *d.Start) {
		return false
	}
	if d.Start != nil && d.Day == nil {
		return false
	}
	if d.Remind != nil && (d.Start == nil || *d.Remind < 0 || *d.Remind > 10080) {
		return false
	}
	if d.NoteID == nil && d.ItemKey != nil {
		return false
	}
	if d.NoteID != nil && !uuidShape.MatchString(strings.ToLower(*d.NoteID)) {
		return false
	}
	if d.ItemKey != nil && !itemKeyShape.MatchString(*d.ItemKey) {
		return false
	}
	if d.Order != nil && (*d.Order < 0 || *d.Order > 1000000) {
		return false
	}
	// A step of another task: its parent is a task id, and it carries no schedule of its own.
	if d.Parent != nil && (!uuidShape.MatchString(strings.ToLower(*d.Parent)) || d.Day != nil || d.Start != nil ||
		d.End != nil || d.Remind != nil || d.Repeat != "none" || d.NoteID != nil) {
		return false
	}
	return true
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
	case KindTask:
		var d taskData
		if !strict(raw, &d) || !d.check() {
			return "", nil, ErrInvalid
		}
		d.Title = strings.TrimSpace(d.Title)
		if d.NoteID != nil {
			lower := strings.ToLower(*d.NoteID)
			d.NoteID = &lower
		}
		v = d
	case KindPage:
		var d pageData
		if !strict(raw, &d) {
			return "", nil, ErrInvalid
		}
		d.Parent = strings.ToLower(d.Parent)
		if !uuidShape.MatchString(d.Parent) || d.Parent == strings.ToLower(id) {
			return "", nil, ErrInvalid
		}
		v = d
	case KindStyle:
		var d styleData
		if !strict(raw, &d) || !styleColors[d.Color] || utf8.RuneCountInString(d.Icon) > 8 ||
			len(d.Icon) > 64 || (d.Color == "" && d.Icon == "") {
			return "", nil, ErrInvalid
		}
		v = d
	case KindDone:
		var d doneData
		if !strict(raw, &d) {
			return "", nil, ErrInvalid
		}
		d.Task = strings.ToLower(d.Task)
		if !uuidShape.MatchString(d.Task) || d.Day == "" || !validDay(&d.Day) || id != doneID(d.Task, d.Day) {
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
	if !uuidShape.MatchString(id) || !kinds[kind] {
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

// Get returns one item of the caller (ErrInvalid for an unknown kind or id, permission.ErrForbiddenOrMissing
// when it does not exist or was removed).
func (s *Service) Get(ctx context.Context, scope permission.Scope, kind, id string) (Item, error) {
	if !scope.Valid() {
		return Item{}, permission.ErrForbiddenOrMissing
	}
	id = strings.ToLower(id)
	if !uuidShape.MatchString(id) || !kinds[kind] {
		return Item{}, ErrInvalid
	}
	var it Item
	err := s.pool.QueryRow(ctx,
		`SELECT kind, id::text, data, deleted, seq, updated_at FROM user_items
		 WHERE user_id = $1::uuid AND kind = $2 AND id = $3::uuid AND NOT deleted`,
		scope.Actor(), kind, id).Scan(&it.Kind, &it.ID, &it.Data, &it.Deleted, &it.Seq, &it.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Item{}, permission.ErrForbiddenOrMissing
	}
	it.UpdatedAt = it.UpdatedAt.UTC()
	return it, err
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
