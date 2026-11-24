// Package bodysync stores and reads note bodies: an append-only log of Yjs updates plus at most one
// compacted snapshot per note. REST (background sync) and the live socket use the same functions.
//
// The server never changes or interprets update bytes: an incoming update is checked with
// Engine.Validate (a structural decode) before anything is locked, then stored exactly as sent. The
// bytes handed to listeners (the live relay) are the stored bytes, and listeners run only after the
// transaction committed, so a rolled-back append is never relayed.
//
// Every write to a note's body runs under the permission module's Write grant (the note's advisory
// lock, then its row FOR UPDATE). A read runs under a Read grant, which holds the row FOR SHARE for
// the whole transaction: every writer of that note (append, compaction, delete, purge, recovered
// copy) needs the row FOR UPDATE, so none can commit between the read's statements and the
// snapshot and the later updates are read as one consistent state.
//
// A body append also bumps the note's version and appends an upsert row to the change log, so a
// device that only polls the change feed learns that the note changed and fetches its body.
package bodysync

import (
	"context"
	"errors"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/changelog"
	"note/api/internal/db"
	"note/api/internal/permission"
	"note/api/internal/yjs"
)

// Limits.
const (
	// MaxUpdateBytes is the largest decoded update accepted (4 MiB).
	MaxUpdateBytes = yjs.MaxUpdateBytes
	// MaxDocBytes bounds a note's stored body: snapshot plus every later update (16 MiB). Compaction
	// merges these parts, so its result stays within the same bound.
	MaxDocBytes = yjs.MaxStateBytes
	// CompactAfterUpdates and CompactAfterBytes are the thresholds that queue a note for compaction.
	CompactAfterUpdates = 200
	CompactAfterBytes   = 1 << 20
	// MaxRefChars is the longest client reference.
	MaxRefChars = 64
)

var (
	// ErrInvalidUpdate means the bytes are not a well formed Yjs update, or the reference is malformed.
	ErrInvalidUpdate = errors.New("bodysync: invalid update")
	// ErrTooLarge means the update, or the note's body with it, is over the limit.
	ErrTooLarge = errors.New("bodysync: too large")
)

// emptyUpdate is a Yjs (v1) update with no structs and an empty delete set: the state of an empty
// document.
var emptyUpdate = []byte{0, 0}

// Appended describes a committed append. Listeners must not modify Data.
type Appended struct {
	NoteID  string
	Actor   string
	Head    int64  // id of the stored update
	Version int64  // the note's version after the append
	Data    []byte // the stored bytes, exactly as received
	Origin  string // who sent it (a socket id; "" for REST), so the relay can skip the sender
	// Pending and PendingBytes count the updates stored after the snapshot, including this one.
	Pending      int
	PendingBytes int64
}

// State is a note's stored body, read consistently.
type State struct {
	Snapshot []byte   // nil when the note was never compacted
	Updates  [][]byte // updates stored after the snapshot, in order
	Head     int64    // id of the newest update included (or the snapshot's upto id; 0 when empty)
}

// Service is the body service.
type Service struct {
	pool   *pgxpool.Pool
	authz  *permission.Authorizer
	engine yjs.Engine

	mu        sync.RWMutex
	listeners []func(Appended)
	compact   func(noteID string)
}

// New returns the service.
func New(pool *pgxpool.Pool, authz *permission.Authorizer, engine yjs.Engine) *Service {
	return &Service{pool: pool, authz: authz, engine: engine}
}

// Engine is the Yjs engine the service uses.
func (s *Service) Engine() yjs.Engine { return s.engine }

// OnAppend registers fn to run after every committed append, in the appending goroutine. It must
// return quickly (the live hub only queues frames).
func (s *Service) OnAppend(fn func(Appended)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.listeners = append(s.listeners, fn)
}

// OnCompactionDue registers fn to run when an append takes a note over a compaction threshold.
func (s *Service) OnCompactionDue(fn func(noteID string)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.compact = fn
}

// CleanRef checks a client reference: empty, or 1 to 64 printable characters.
func CleanRef(ref string) (string, error) {
	if ref == "" {
		return "", nil
	}
	if !utf8.ValidString(ref) || utf8.RuneCountInString(ref) > MaxRefChars {
		return "", ErrInvalidUpdate
	}
	if strings.IndexFunc(ref, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0 {
		return "", ErrInvalidUpdate
	}
	return ref, nil
}

// Check validates an update without touching the database: size first, then the decode check.
func (s *Service) Check(update []byte) error {
	if len(update) == 0 {
		return ErrInvalidUpdate
	}
	if len(update) > MaxUpdateBytes {
		return ErrTooLarge
	}
	if err := s.engine.Validate(update); err != nil {
		if errors.Is(err, yjs.ErrTooLarge) {
			return ErrTooLarge
		}
		return ErrInvalidUpdate
	}
	return nil
}

// Append stores one update for the note. The answer for a note that is not the caller's (or does
// not exist) is permission.ErrForbiddenOrMissing; a deleted note gives permission.ErrDeleted (the
// caller then makes a recovered copy) and a purged one permission.ErrPurged. Nothing is stored in
// any of those cases.
func (s *Service) Append(ctx context.Context, scope permission.Scope, noteID string, update []byte, ref, origin string) (Appended, error) {
	if !scope.Valid() {
		return Appended{}, permission.ErrForbiddenOrMissing
	}
	ref, err := CleanRef(ref)
	if err != nil {
		return Appended{}, err
	}
	// The decode check runs before any lock is taken: it is CPU work on untrusted bytes.
	if err := s.Check(update); err != nil {
		return Appended{}, err
	}
	var out Appended
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Write)
		if err != nil {
			return err
		}
		out, err = appendLocked(ctx, tx, s.engine, g, update, ref)
		return err
	})
	if err != nil {
		return Appended{}, err
	}
	out.Origin = origin
	s.afterCommit(out)
	return out, nil
}

// appendLocked stores the update under a Write grant held by tx. It is the only function that
// inserts into yjs_updates for a live note.
func appendLocked(ctx context.Context, tx pgx.Tx, engine yjs.Engine, g permission.Granted, update []byte, ref string) (Appended, error) {
	if !g.Is(permission.Write) || !g.HeldBy(tx) {
		return Appended{}, permission.ErrForbiddenOrMissing
	}
	if err := rollSession(ctx, tx, engine, g); err != nil {
		return Appended{}, err
	}
	var snapBytes, logBytes int64
	var logCount int
	if err := tx.QueryRow(ctx,
		`SELECT coalesce((SELECT bytes FROM yjs_snapshots WHERE note_id = $1::uuid), 0),
		        coalesce(sum(octet_length(data)), 0), count(*)
		 FROM yjs_updates WHERE note_id = $1::uuid`, g.NoteID()).Scan(&snapBytes, &logBytes, &logCount); err != nil {
		return Appended{}, err
	}
	if snapBytes+logBytes+int64(len(update)) > MaxDocBytes {
		return Appended{}, ErrTooLarge
	}
	var head int64
	if err := tx.QueryRow(ctx,
		`INSERT INTO yjs_updates (note_id, data, client_ref) VALUES ($1::uuid, $2, NULLIF($3, '')) RETURNING id`,
		g.NoteID(), update, ref).Scan(&head); err != nil {
		return Appended{}, err
	}
	var version int64
	if err := tx.QueryRow(ctx,
		`UPDATE notes SET version = version + 1, updated_at = now() WHERE id = $1::uuid RETURNING version`,
		g.NoteID()).Scan(&version); err != nil {
		return Appended{}, err
	}
	if _, err := changelog.AppendNote(ctx, tx, g.NoteID(), changelog.KindUpsert, version); err != nil {
		return Appended{}, err
	}
	return Appended{
		NoteID: g.NoteID(), Actor: g.Actor(), Head: head, Version: version, Data: update,
		Pending: logCount + 1, PendingBytes: logBytes + int64(len(update)),
	}, nil
}

func (s *Service) afterCommit(a Appended) {
	s.mu.RLock()
	listeners := append([]func(Appended){}, s.listeners...)
	compact := s.compact
	s.mu.RUnlock()
	for _, fn := range listeners {
		fn(a)
	}
	if compact != nil && (a.Pending >= CompactAfterUpdates || a.PendingBytes >= CompactAfterBytes) {
		compact(a.NoteID)
	}
}

// Read returns the note's stored body in one consistent read.
func (s *Service) Read(ctx context.Context, scope permission.Scope, noteID string) (State, error) {
	if !scope.Valid() {
		return State{}, permission.ErrForbiddenOrMissing
	}
	var st State
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Read)
		if err != nil {
			return err
		}
		st, err = ReadLocked(ctx, tx, g)
		return err
	})
	return st, err
}

// ReadLocked reads the body under a grant held by tx (any action: every grant locks the row).
func ReadLocked(ctx context.Context, tx pgx.Tx, g permission.Granted) (State, error) {
	if !g.Valid() || !g.HeldBy(tx) {
		return State{}, permission.ErrForbiddenOrMissing
	}
	var st State
	err := tx.QueryRow(ctx, `SELECT data, upto_update_id FROM yjs_snapshots WHERE note_id = $1::uuid`, g.NoteID()).
		Scan(&st.Snapshot, &st.Head)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return State{}, err
	}
	rows, err := tx.Query(ctx, `SELECT id, data FROM yjs_updates WHERE note_id = $1::uuid ORDER BY id`, g.NoteID())
	if err != nil {
		return State{}, err
	}
	defer rows.Close()
	st.Updates = [][]byte{}
	for rows.Next() {
		var id int64
		var data []byte
		if err := rows.Scan(&id, &data); err != nil {
			return State{}, err
		}
		st.Updates = append(st.Updates, data)
		st.Head = id
	}
	return st, rows.Err()
}

// Parts returns the snapshot (if any) followed by the updates.
func (st State) Parts() [][]byte {
	parts := make([][]byte, 0, len(st.Updates)+1)
	if st.Snapshot != nil {
		parts = append(parts, st.Snapshot)
	}
	return append(parts, st.Updates...)
}

// Sync is what a client with state vector sv lacks. Normally it is one update: the diff of the
// complete merged state against sv (or the whole merged state when sv is empty). If the engine
// cannot merge or diff the stored parts, the parts themselves are returned unchanged (Yjs ignores
// what a client already has), so a client always receives everything.
func (s *Service) Sync(ctx context.Context, scope permission.Scope, noteID string, sv []byte) (data [][]byte, head int64, err error) {
	st, err := s.Read(ctx, scope, noteID)
	if err != nil {
		return nil, 0, err
	}
	return s.SyncFrom(st, sv), st.Head, nil
}

// SyncFrom computes what Sync returns from a state already read.
func (s *Service) SyncFrom(st State, sv []byte) [][]byte {
	parts := st.Parts()
	if len(parts) == 0 {
		return [][]byte{append([]byte(nil), emptyUpdate...)}
	}
	merged := parts[0]
	if len(parts) > 1 {
		m, err := s.engine.Merge(parts)
		if err != nil {
			return parts
		}
		merged = m
	}
	if len(sv) == 0 {
		return [][]byte{merged}
	}
	diff, err := s.engine.Diff(merged, sv)
	if err != nil {
		return parts
	}
	return [][]byte{diff}
}

// AppendInTx stores an update under a Write grant held by tx, for callers that change several
// things in one transaction (the recovered copy). The update must have passed Check. After the
// transaction commits, the caller must pass the result to Committed so listeners run.
func (s *Service) AppendInTx(ctx context.Context, tx pgx.Tx, g permission.Granted, update []byte, ref string) (Appended, error) {
	ref, err := CleanRef(ref)
	if err != nil {
		return Appended{}, err
	}
	return appendLocked(ctx, tx, s.engine, g, update, ref)
}

// Committed runs the after-commit listeners for an append made with AppendInTx.
func (s *Service) Committed(a Appended) { s.afterCommit(a) }
