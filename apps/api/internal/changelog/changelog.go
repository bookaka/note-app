// Package changelog writes and reads the single global change log.
//
// Every committed change to a note appends one row through Append, and every change to a folder
// through AppendFolder; both go through one shared writer and are the only functions that write the
// table (a trigger rejects any other way). Append takes the next number from change_counter
// with UPDATE ... RETURNING; that row lock is held until the transaction commits, so writers are
// serialized and a number becomes visible in the order it was handed out. A reader that has seen
// number N has therefore seen every smaller one, and a rolled-back transaction burns no number.
// This costs write concurrency, which does not matter for about ten users.
//
// Rows carry ids and versions only, never content.
//
// Rules for callers: use the default READ COMMITTED isolation (db.InTx does). Under REPEATABLE READ
// or SERIALIZABLE concurrent writers would fail with a serialization error instead of waiting for
// the counter lock. Call Append as the last statement of a short transaction (the lock is held until
// commit; db.InTx limits a wait to 3 seconds), keep multi-note work to one note per transaction so it
// cannot deadlock on per-note locks, and treat lock_timeout (55P03) and deadlock (40P01) errors as
// retryable "try again" failures, never as a sign-out.
package changelog

import (
	"context"
	"errors"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5"
)

// Kinds of change.
const (
	KindUpsert    = "upsert"
	KindTombstone = "tombstone"
	KindPurged    = "purged"
	KindNotice    = "notice"
	// KindRevoked tells one recipient that their access to a shared note ended (P4).
	KindRevoked = "revoked"
)

// Entities a row can describe.
const (
	EntityNote   = "note"
	EntityFolder = "folder"
)

// MaxLimit is the largest page List returns.
const MaxLimit = 200

// Change is one row of the log.
type Change struct {
	Seq            int64
	AudienceUserID string
	Entity         string // EntityNote or EntityFolder
	NoteID         string // set for a note row, empty for a folder row
	FolderID       string // set for a folder row, empty for a note row
	Kind           string
	NoteVersion    int64 // the version of the note or folder the row is about
	CreatedAt      time.Time
}

var uuidShape = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func validKind(kind string) bool {
	switch kind {
	case KindUpsert, KindTombstone, KindPurged, KindNotice, KindRevoked:
		return true
	}
	return false
}

// Append adds a note row for audience inside the caller's transaction and returns its sequence number.
func Append(ctx context.Context, tx pgx.Tx, audience, noteID, kind string, version int64) (int64, error) {
	return appendRow(ctx, tx, EntityNote, audience, noteID, kind, version)
}

// AppendNote adds a note row for every user who can see the note: its owner and every recipient
// of a share (P4, S6). The shares are read inside the caller's transaction, which holds the note's
// lock, so the audience matches the access at commit. It returns the owner's row number.
func AppendNote(ctx context.Context, tx pgx.Tx, noteID, kind string, version int64) (int64, error) {
	audience, err := NoteAudience(ctx, tx, noteID)
	if err != nil {
		return 0, err
	}
	if len(audience) == 0 {
		return 0, errors.New("changelog: the note has no owner")
	}
	first := int64(0)
	for i, user := range audience {
		seq, err := appendRow(ctx, tx, EntityNote, user, noteID, kind, version)
		if err != nil {
			return 0, err
		}
		if i == 0 {
			first = seq
		}
	}
	return first, nil
}

// NoteAudience is the note's owner followed by the recipients of its shares, in id order. Every
// share row counts: a share whose team membership ended is deleted in the same transaction as
// that membership, so rows and validity agree at commit.
func NoteAudience(ctx context.Context, tx pgx.Tx, noteID string) ([]string, error) {
	rows, err := tx.Query(ctx,
		`SELECT owner_id::text, 0 AS o FROM notes WHERE id = $1::uuid
		 UNION ALL
		 SELECT recipient_id::text, 1 FROM shares WHERE note_id = $1::uuid
		 ORDER BY 2, 1`, noteID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		var order int
		if err := rows.Scan(&id, &order); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// AppendFolder adds a folder row for audience inside the caller's transaction and returns its
// sequence number. It shares the counter and the ordering guarantee with Append.
func AppendFolder(ctx context.Context, tx pgx.Tx, audience, folderID, kind string, version int64) (int64, error) {
	return appendRow(ctx, tx, EntityFolder, audience, folderID, kind, version)
}

// appendRow is the one writer: it takes the next number and inserts the row with the id in the
// column that matches the entity.
func appendRow(ctx context.Context, tx pgx.Tx, entity, audience, id, kind string, version int64) (int64, error) {
	if !validKind(kind) {
		return 0, errors.New("changelog: unknown kind")
	}
	if !uuidShape.MatchString(audience) || !uuidShape.MatchString(id) {
		return 0, errors.New("changelog: audience and note or folder id must be uuids")
	}
	if version < 0 {
		return 0, errors.New("changelog: negative version")
	}
	var seq int64
	if err := tx.QueryRow(ctx, `UPDATE change_counter SET value = value + 1 WHERE id = 1 RETURNING value`).Scan(&seq); err != nil {
		return 0, err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO change_log (seq, audience_user_id, entity, note_id, folder_id, kind, note_version)
		 VALUES ($1, $2::uuid, $3,
		         CASE WHEN $3 = 'note' THEN $4::uuid END,
		         CASE WHEN $3 = 'folder' THEN $4::uuid END,
		         $5, $6)`, seq, audience, entity, id, kind, version); err != nil {
		return 0, err
	}
	return seq, nil
}

// Querier is what List needs; both a pool and a transaction satisfy it.
type Querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// List returns up to limit rows for the audience with seq greater than cursor, in sequence order,
// and whether more rows follow.
func List(ctx context.Context, q Querier, audience string, cursor int64, limit int) ([]Change, bool, error) {
	if cursor < 0 {
		return nil, false, errors.New("changelog: negative cursor")
	}
	if limit < 1 || limit > MaxLimit {
		return nil, false, errors.New("changelog: limit must be 1 to 200")
	}
	if !uuidShape.MatchString(audience) {
		return nil, false, errors.New("changelog: audience must be a uuid")
	}
	rows, err := q.Query(ctx,
		`SELECT seq, audience_user_id::text, entity, COALESCE(note_id::text, ''), COALESCE(folder_id::text, ''), kind, note_version, created_at
		 FROM change_log WHERE audience_user_id = $1::uuid AND seq > $2 ORDER BY seq LIMIT $3`,
		audience, cursor, limit+1)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	var out []Change
	for rows.Next() {
		var c Change
		if err := rows.Scan(&c.Seq, &c.AudienceUserID, &c.Entity, &c.NoteID, &c.FolderID, &c.Kind, &c.NoteVersion, &c.CreatedAt); err != nil {
			return nil, false, err
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	more := len(out) > limit
	if more {
		out = out[:limit]
	}
	return out, more, nil
}
