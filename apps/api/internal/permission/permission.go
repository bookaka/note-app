// Package permission is the only place that decides who may touch a note or a folder. Every service
// function that reads or writes a note, its change rows, its Yjs data or its notices takes a Granted
// (or, for lists, a Scope), and every one that touches a folder takes a FolderGranted; only this
// package can make one. Handlers and the live socket contain no separate checks. In this phase the
// rule is the simplest one: only the owner (for folders too). Sharing (P4) extends decide, nothing
// else. Folders are authorized by AuthorizeFolder, which uses the same decide and the same lock
// modes as notes, on the folders table and its own advisory-lock namespace.
//
// Deny by default, and say as little as possible: a stranger gets one single error value whether
// the note is live, deleted, purged or never existed. The owner learns the state (deleted, purged),
// because the app needs it.
//
// Locking: a stranger or a missing note is refused by a plain, lock-free read and never takes a lock,
// so lock waits cannot reveal that a note exists or is busy. Only the owner then takes the locks:
// write actions a per-note advisory lock first and then the note row FOR UPDATE, read actions the
// row FOR SHARE. The order is always advisory lock, then row lock, so two writers cannot deadlock by
// upgrading a share lock, and everything that changes a note's state (append, compaction, delete,
// restore, purge, recovered copies) serializes per note. After locking, the row is read again and
// decided again, because it may have changed while waiting.
//
// Rules for services: use one action per transaction (a Read followed by a Write in one transaction
// can deadlock with a concurrent one); authorize several notes in sorted id order; a transaction that
// needs folders and notes authorizes the folder(s) first (several folders in sorted id order), then
// the notes (for example a note moved into a folder: the folder, then the note); run under READ
// COMMITTED (Authorize refuses to run under a stricter level, where a lock on a changed row would
// fail with a serialization error only for notes that exist). Authorize does not look at disabled
// accounts: the session layer already refuses their tokens. A service function must call
// granted.Valid(), granted.Is(<the action it performs>) and granted.HeldBy(tx) before it acts.
package permission

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
)

// Action is what the caller wants to do with a note.
type Action string

const (
	// Read reads a live note or its body.
	Read Action = "read"
	// Write changes a live note or appends to its body.
	Write Action = "write"
	// Delete soft-deletes a live note.
	Delete Action = "delete"
	// Restore brings a deleted note back (also allowed on a live note: the service treats it as a no-op).
	Restore Action = "restore"
	// Purge deletes a note for good ("delete now"), live or already deleted.
	Purge Action = "purge"
	// Share adds or removes the note's shares (owner only, live note).
	Share Action = "share"
	// Recover turns an edit that reached a deleted note into the editor's recovered copy (owner or
	// recipient; deleted, not purged). It grants nothing on the deleted note itself.
	Recover Action = "recover"
)

var (
	// ErrForbiddenOrMissing is the single answer for a note that is not yours, does not exist,
	// or for a malformed request. It is deliberately one value.
	ErrForbiddenOrMissing = errors.New("permission: not found")
	// ErrDeleted means the owner asked for a deleted note in a way that needs it to be live.
	ErrDeleted = errors.New("permission: note is deleted")
	// ErrPurged means the note was purged for good (only ever told to its owner).
	ErrPurged = errors.New("permission: note is purged")
)

var uuidShape = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func normalize(id string) (string, bool) {
	id = strings.ToLower(id)
	return id, uuidShape.MatchString(id)
}

// requiresLive lists the actions that need the note not to be deleted. Restore and Purge work on
// deleted notes; nothing works on a purged one.
func requiresLive(a Action) (live, known bool) {
	switch a {
	case Read, Write, Delete, Share:
		return true, true
	case Restore, Purge, Recover:
		return false, true
	}
	return false, false
}

func writes(a Action) bool { return a != Read }

// recipientMay lists what a recipient of a valid share may do (S3): read and write the note, and
// have an edit to the deleted note kept in a recovered copy. Everything else is the owner's.
func recipientMay(a Action) bool { return a == Read || a == Write || a == Recover }

// decide is the whole policy, as a pure function (see the table test). The order is: permission
// first (so a stranger learns nothing), then deleted, then purged. shared means the actor holds a
// valid share of the note (both still in the share's team).
func decide(actor, owner string, shared, exists, deleted, purged bool, action Action) error {
	live, known := requiresLive(action)
	if !known || actor == "" || !exists || action == Maintain {
		return ErrForbiddenOrMissing
	}
	if actor != owner {
		if !shared {
			return ErrForbiddenOrMissing
		}
		if !recipientMay(action) {
			return ErrNotOwner
		}
	}
	if purged {
		return ErrPurged
	}
	if action == Recover && !deleted {
		return ErrNotDeletedForRecover
	}
	if deleted && live {
		return ErrDeleted
	}
	return nil
}

// ErrNotDeletedForRecover means a Recover was asked for a note that is live (restored meanwhile).
var ErrNotDeletedForRecover = errors.New("permission: the note is not deleted")

// Granted proves that Authorize allowed an action on a note. Its fields are unexported, so only this
// package can make a valid one; the zero value is not valid. Service functions must check Valid.
type Granted struct {
	ok      bool
	action  Action
	tx      pgx.Tx
	noteID  string
	actor   string
	version int64
	deleted bool
	owner   string
}

// Owner is the note's owner (equal to Actor unless the actor is a recipient of a share).
func (g Granted) Owner() string { return g.owner }

// Shared reports whether the grant was made to a recipient of a share, not to the owner.
func (g Granted) Shared() bool { return g.ok && g.owner != g.actor }

// Is reports whether this grant authorizes exactly this action. A Read grant (which holds only a
// share lock) never authorizes a write, a Delete grant never authorizes Purge, and so on.
func (g Granted) Is(action Action) bool { return g.ok && g.action == action }

// Action is the action this grant was made for ("" for the zero value).
func (g Granted) Action() Action { return g.action }

// HeldBy reports whether tx is the transaction whose locks back this grant. A grant must not be
// used after its transaction ended or in another transaction.
func (g Granted) HeldBy(tx pgx.Tx) bool { return g.ok && g.tx != nil && tx != nil && g.tx == tx }

// Valid reports whether this came from a successful Authorize.
func (g Granted) Valid() bool { return g.ok }

// NoteID is the note (lower case), or "" for the zero value.
func (g Granted) NoteID() string { return g.noteID }

// Actor is the user the grant was made for.
func (g Granted) Actor() string { return g.actor }

// Version is the note's version as read under the lock.
func (g Granted) Version() int64 { return g.version }

// Deleted reports whether the note was soft-deleted when the grant was made (only possible for
// Restore and Purge).
func (g Granted) Deleted() bool { return g.deleted }

// Scope proves that a request is for one signed-in user's own data (lists, the change feed,
// notices). Services filter by Actor in SQL. The zero value is not valid.
type Scope struct {
	ok    bool
	actor string
}

// ScopeFor makes the scope of a signed-in user.
func ScopeFor(actor string) (Scope, error) {
	id, ok := normalize(actor)
	if !ok {
		return Scope{}, ErrForbiddenOrMissing
	}
	return Scope{ok: true, actor: id}, nil
}

// Valid reports whether this came from ScopeFor.
func (s Scope) Valid() bool { return s.ok }

// Actor is the user (lower case).
func (s Scope) Actor() string { return s.actor }

// Authorizer decides access to notes.
type Authorizer struct{}

// New returns the Authorizer.
func New() *Authorizer { return &Authorizer{} }

// resource is the kind of row a grant protects. Notes and folders are decided by the same function
// (decide) and locked the same way; only the table and the advisory-lock namespace differ. The
// fields are constants of this package, never built from input.
type resource struct {
	table     string
	namespace int32
}

var (
	noteResource   = resource{table: "notes", namespace: advisoryNamespace}
	folderResource = resource{table: "folders", namespace: folderAdvisoryNamespace}
)

// advisoryNamespace separates the per-note advisory locks from the other advisory locks of the
// program (the first account, the test databases), which use the single-bigint form.
const advisoryNamespace int32 = 7270

// folderAdvisoryNamespace is the same for folders, so a folder and a note never share a lock.
const folderAdvisoryNamespace int32 = 7271

// rowState is what one read of a note or folder row found.
type rowState struct {
	owner           string
	deleted, purged bool
	version         int64
	exists          bool
	shared          bool // the actor holds a valid share (notes only)
}

func (r resource) read(ctx context.Context, tx pgx.Tx, id, lock string) (rowState, error) {
	var s rowState
	err := tx.QueryRow(ctx,
		`SELECT owner_id::text, deleted_at IS NOT NULL, purged_at IS NOT NULL, version
		 FROM `+r.table+` WHERE id = $1::uuid `+lock, id).Scan(&s.owner, &s.deleted, &s.purged, &s.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return rowState{}, nil
	}
	s.exists = err == nil
	return s, err
}

// readFor is read plus, for a note the actor does not own, whether the actor holds a valid share:
// a share row whose team still has both the owner and the recipient as members (S2).
func (r resource) readFor(ctx context.Context, tx pgx.Tx, actor, id, lock string) (rowState, error) {
	s, err := r.read(ctx, tx, id, lock)
	if err != nil || !s.exists || s.owner == actor || r.table != noteResource.table {
		return s, err
	}
	err = tx.QueryRow(ctx, validShareSQL, id, actor, s.owner).Scan(&s.shared)
	return s, err
}

// validShareSQL is the one definition of a valid share ($1 note, $2 recipient, $3 owner).
const validShareSQL = `SELECT EXISTS (
	SELECT 1 FROM shares sh
	JOIN team_members o ON o.team_id = sh.team_id AND o.user_id = $3::uuid
	JOIN team_members m ON m.team_id = sh.team_id AND m.user_id = sh.recipient_id
	WHERE sh.note_id = $1::uuid AND sh.recipient_id = $2::uuid)`

func (r resource) advisoryLock(ctx context.Context, tx pgx.Tx, id string) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1, hashtext($2))`, r.namespace, id)
	return err
}

// authorize is the one implementation behind Authorize and AuthorizeFolder. It returns the
// normalized actor and id and the row state read under the lock.
func (r resource) authorize(ctx context.Context, tx pgx.Tx, actor, id string, action Action) (actorID, rowID string, s rowState, err error) {
	if tx == nil {
		return "", "", rowState{}, errors.New("permission: Authorize needs a transaction")
	}
	actorID, okActor := normalize(actor)
	rowID, okRow := normalize(id)
	if _, known := requiresLive(action); !known || !okActor || !okRow {
		return "", "", rowState{}, ErrForbiddenOrMissing
	}

	var level string
	if err := tx.QueryRow(ctx, `SELECT current_setting('transaction_isolation')`).Scan(&level); err != nil {
		return "", "", rowState{}, err
	}
	if level != "read committed" {
		return "", "", rowState{}, errors.New("permission: Authorize must run under READ COMMITTED")
	}

	// 1. A lock-free look decides everything a stranger could learn: not the owner, or no such
	// row, is refused at once, taking no lock and waiting for nothing.
	s, err = r.readFor(ctx, tx, actorID, rowID, "")
	if err != nil {
		return "", "", rowState{}, err
	}
	if err := decide(actorID, s.owner, s.shared, s.exists, s.deleted, s.purged, action); err != nil {
		return "", "", rowState{}, err
	}

	// 2. Only the owner (or a recipient) locks, then looks again: the row or the share may have
	// changed while waiting.
	lock := "FOR SHARE"
	if writes(action) {
		if err := r.advisoryLock(ctx, tx, rowID); err != nil {
			return "", "", rowState{}, err
		}
		lock = "FOR UPDATE"
	}
	s, err = r.readFor(ctx, tx, actorID, rowID, lock)
	if err != nil {
		return "", "", rowState{}, err
	}
	if err := decide(actorID, s.owner, s.shared, s.exists, s.deleted, s.purged, action); err != nil {
		return "", "", rowState{}, err
	}
	return actorID, rowID, s, nil
}

// maintain is the one implementation behind Maintain and MaintainFolder: the locks of a write
// (advisory lock, then the row FOR UPDATE) without an owner check.
func (r resource) maintain(ctx context.Context, tx pgx.Tx, id string) (rowID string, s rowState, err error) {
	if tx == nil {
		return "", rowState{}, errors.New("permission: Maintain needs a transaction")
	}
	rowID, ok := normalize(id)
	if !ok {
		return "", rowState{}, ErrForbiddenOrMissing
	}
	if err := r.advisoryLock(ctx, tx, rowID); err != nil {
		return "", rowState{}, err
	}
	s, err = r.read(ctx, tx, rowID, "FOR UPDATE")
	if err != nil {
		return "", rowState{}, err
	}
	if !s.exists {
		return "", rowState{}, ErrForbiddenOrMissing
	}
	if s.purged {
		return "", rowState{}, ErrPurged
	}
	return rowID, s, nil
}

// Authorize decides whether actor may perform action on the note, inside the caller's transaction,
// and takes the locks described in the package comment. The transaction must stay open for as long
// as the note is being changed.
func (a *Authorizer) Authorize(ctx context.Context, tx pgx.Tx, actor, noteID string, action Action) (Granted, error) {
	actorID, note, s, err := noteResource.authorize(ctx, tx, actor, noteID, action)
	if err != nil {
		return Granted{}, err
	}
	return Granted{ok: true, action: action, tx: tx, noteID: note, actor: actorID, version: s.version, deleted: s.deleted, owner: s.owner}, nil
}

// Maintain is the action of the server's own background jobs (compaction, the purge job). It is
// never granted to a user: only Authorizer.Maintain and Authorizer.MaintainFolder make it, and no
// handler calls them.
const Maintain Action = "maintain"

// Maintain locks a note for a background job, the same way a write does (advisory lock, then the
// row FOR UPDATE), without an owner check. The grant reports the owner as Actor and the note's
// deleted state; a purged note gives ErrPurged and a missing one ErrForbiddenOrMissing.
func (a *Authorizer) Maintain(ctx context.Context, tx pgx.Tx, noteID string) (Granted, error) {
	note, s, err := noteResource.maintain(ctx, tx, noteID)
	if err != nil {
		return Granted{}, err
	}
	return Granted{ok: true, action: Maintain, tx: tx, noteID: note, actor: s.owner, version: s.version, deleted: s.deleted, owner: s.owner}, nil
}

// FolderGranted proves that AuthorizeFolder (or MaintainFolder) allowed an action on a folder. Like
// Granted its fields are unexported, so only this package can make a valid one; the zero value is
// not valid. Service functions that touch a folder must check Valid, Is(<the action they perform>)
// and HeldBy(tx) before they act.
type FolderGranted struct {
	ok       bool
	action   Action
	tx       pgx.Tx
	folderID string
	actor    string
	version  int64
	deleted  bool
}

// Is reports whether this grant authorizes exactly this action (a Read grant holds only a share
// lock and never authorizes a write).
func (g FolderGranted) Is(action Action) bool { return g.ok && g.action == action }

// Action is the action this grant was made for ("" for the zero value).
func (g FolderGranted) Action() Action { return g.action }

// HeldBy reports whether tx is the transaction whose locks back this grant.
func (g FolderGranted) HeldBy(tx pgx.Tx) bool { return g.ok && g.tx != nil && tx != nil && g.tx == tx }

// Valid reports whether this came from a successful AuthorizeFolder or MaintainFolder.
func (g FolderGranted) Valid() bool { return g.ok }

// FolderID is the folder (lower case), or "" for the zero value.
func (g FolderGranted) FolderID() string { return g.folderID }

// Actor is the user the grant was made for (the owner, for a maintenance grant).
func (g FolderGranted) Actor() string { return g.actor }

// Version is the folder's version as read under the lock.
func (g FolderGranted) Version() int64 { return g.version }

// Deleted reports whether the folder was soft-deleted when the grant was made (only possible for
// Restore, Purge and Maintain).
func (g FolderGranted) Deleted() bool { return g.deleted }

// AuthorizeFolder is Authorize for folders: the same actions, the same errors (a stranger, a missing
// folder and a malformed id all get ErrForbiddenOrMissing), the same decision (decide) and the same
// locks (write actions: a per-folder advisory lock, then the row FOR UPDATE; Read: FOR SHARE).
func (a *Authorizer) AuthorizeFolder(ctx context.Context, tx pgx.Tx, actor, folderID string, action Action) (FolderGranted, error) {
	actorID, folder, s, err := folderResource.authorize(ctx, tx, actor, folderID, action)
	if err != nil {
		return FolderGranted{}, err
	}
	return FolderGranted{ok: true, action: action, tx: tx, folderID: folder, actor: actorID, version: s.version, deleted: s.deleted}, nil
}

// MaintainFolder is Maintain for folders, for the purge job: it locks like a write, without an owner
// check, and reports the owner as Actor.
func (a *Authorizer) MaintainFolder(ctx context.Context, tx pgx.Tx, folderID string) (FolderGranted, error) {
	folder, s, err := folderResource.maintain(ctx, tx, folderID)
	if err != nil {
		return FolderGranted{}, err
	}
	return FolderGranted{ok: true, action: Maintain, tx: tx, folderID: folder, actor: s.owner, version: s.version, deleted: s.deleted}, nil
}
