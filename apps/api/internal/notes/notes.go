// Package notes holds the note metadata service: create, list and patch, with idempotency keys,
// server-assigned versions and the change log. Every function that touches a note takes a
// permission.Granted (obtained inside the same transaction) or a permission.Scope. A note points at
// its folder by id (folder_id); the old folder text column stays in the database, always empty.
package notes

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/changelog"
	"note/api/internal/db"
	"note/api/internal/folders"
	"note/api/internal/idempotency"
	"note/api/internal/permission"
)

// Errors the HTTP layer maps to contract error codes.
var (
	// ErrIDUnavailable: the id belongs to another account or was purged. It reveals nothing else.
	ErrIDUnavailable = errors.New("notes: id unavailable")
	// ErrAlreadyExists: the caller's own note with that id exists.
	ErrAlreadyExists = errors.New("notes: note already exists")
	// ErrIdempotencyMismatch: the key was used with a different request.
	ErrIdempotencyMismatch = idempotency.ErrMismatch
	// ErrInvalid wraps a validation message safe to show.
	ErrInvalid = errors.New("notes: invalid")
	// ErrBadCursor: the list cursor is not one we issued.
	ErrBadCursor = errors.New("notes: bad cursor")
)

// Limits (also enforced by the database).
const (
	MaxTitleChars = 500
	MaxTags       = 50
	MaxTagChars   = 64
)

// Note is the metadata view of a note.
type Note struct {
	ID          string     `json:"id"`
	Title       string     `json:"title"`
	FolderID    *string    `json:"folder_id"`
	Tags        []string   `json:"tags"`
	Version     int64      `json:"version"`
	DeletedAt   *time.Time `json:"deleted_at"`
	PurgeAfter  *time.Time `json:"purge_after"`
	DeletedWith *string    `json:"deleted_with"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	OwnerID     string     `json:"owner_id"`
	// Access is "owner" or "shared" (the caller holds a share of someone else's note).
	Access string `json:"access"`
}

// Access values.
const (
	AccessOwner  = "owner"
	AccessShared = "shared"
)

// ViewFor is the note as actor may see it: a recipient gets access "shared" and never the
// owner's folder or trash branch (S5).
func (n Note) ViewFor(actor string) Note {
	if n.OwnerID == "" || n.OwnerID == actor {
		n.Access = AccessOwner
		return n
	}
	n.Access = AccessShared
	n.FolderID = nil
	n.DeletedWith = nil
	return n
}

// Result is the answer of a create or a patch.
type Result struct {
	Note       Note `json:"note"`
	Superseded bool `json:"superseded"`
}

// Reply is a result together with the HTTP status it was (or will be) sent with.
type Reply struct {
	Status int
	Result Result
	Replay bool // true when this is a stored answer to a repeated Idempotency-Key
}

// CreateInput is a create request. Nil fields use the defaults (no title, the top level, no tags).
type CreateInput struct {
	ID       string
	Title    *string
	FolderID *string
	Tags     *[]string
}

// PatchInput is a patch request. Only the fields that are set change; FolderID moves the note into
// that folder and ClearFolder moves it to the top level (the two cannot be combined).
type PatchInput struct {
	BaseVersion int64
	Title       *string
	FolderID    *string
	ClearFolder bool
	Tags        *[]string
}

// Service is the notes service.
type Service struct {
	pool  *pgxpool.Pool
	authz *permission.Authorizer
	now   func() time.Time
}

// New returns a Service. pool may be nil in tests that never reach the database.
func New(pool *pgxpool.Pool, authz *permission.Authorizer) *Service {
	return &Service{pool: pool, authz: authz, now: time.Now}
}

var uuidShape = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func invalid(msg string) error { return errors.Join(ErrInvalid, errors.New(msg)) }

// Message returns the safe validation message of an ErrInvalid error.
func Message(err error) string {
	parts := strings.Split(err.Error(), "\n")
	return parts[len(parts)-1]
}

func validateText(title *string, tags *[]string) error {
	if title != nil && (utf8.RuneCountInString(*title) > MaxTitleChars || !utf8.ValidString(*title) || strings.ContainsRune(*title, 0)) {
		return invalid("title is too long or not valid text")
	}
	if tags != nil {
		if len(*tags) > MaxTags {
			return invalid("too many tags")
		}
		for _, tag := range *tags {
			if tag == "" || utf8.RuneCountInString(tag) > MaxTagChars || !utf8.ValidString(tag) || strings.ContainsRune(tag, 0) {
				return invalid("a tag is empty, too long or not valid text")
			}
		}
	}
	return nil
}

// normalizeFolderID lower-cases an optional folder id and checks its shape.
func normalizeFolderID(id *string) (*string, error) {
	if id == nil {
		return nil, nil
	}
	v := strings.ToLower(*id)
	if !uuidShape.MatchString(v) {
		return nil, invalid("folder_id must be a uuid")
	}
	return &v, nil
}

// requestHash identifies a request for idempotency (see idempotency.Hash).
func requestHash(method, path string, body any) ([]byte, error) {
	return idempotency.Hash(method, path, body)
}

// begin claims an idempotency key inside tx. It returns (nil, nil) when the caller owns the key and
// must do the work, or the stored reply when the key was already completed. Two concurrent requests
// with one key serialize on the insert: the second waits, then sees the first's stored answer.
func begin(ctx context.Context, tx pgx.Tx, userID, key string, hash []byte) (*Reply, error) {
	stored, err := idempotency.Claim(ctx, tx, userID, key, hash)
	if errors.Is(err, idempotency.ErrBadKey) {
		return nil, invalid("the Idempotency-Key is not valid")
	}
	if err != nil || stored == nil {
		return nil, err
	}
	var res Result
	if err := json.Unmarshal(stored.Body, &res); err != nil {
		return nil, err
	}
	return &Reply{Status: stored.Status, Result: res, Replay: true}, nil
}

// finish stores the answer under the key (in the same transaction as the change).
func finish(ctx context.Context, tx pgx.Tx, userID, key string, noteID string, reply Reply) error {
	return idempotency.Store(ctx, tx, userID, key, noteID, reply.Status, reply.Result)
}

const noteColumns = `id::text, title, folder_id::text, tags, version, deleted_at, purge_after, deleted_with::text, created_at, updated_at, owner_id::text`

func scanNote(row pgx.Row) (Note, error) {
	var n Note
	err := row.Scan(&n.ID, &n.Title, &n.FolderID, &n.Tags, &n.Version, &n.DeletedAt, &n.PurgeAfter, &n.DeletedWith, &n.CreatedAt, &n.UpdatedAt, &n.OwnerID)
	n.Access = AccessOwner
	if n.Tags == nil {
		n.Tags = []string{}
	}
	// The driver gives times in the process's zone; every answer carries UTC ("Z").
	n.CreatedAt, n.UpdatedAt = n.CreatedAt.UTC(), n.UpdatedAt.UTC()
	n.DeletedAt, n.PurgeAfter = utcPtr(n.DeletedAt), utcPtr(n.PurgeAfter)
	return n, err
}

func utcPtr(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

// Create makes a note with a client-chosen id, at the top level or in the caller's own live folder.
func (s *Service) Create(ctx context.Context, scope permission.Scope, key string, in CreateInput) (Reply, error) {
	if !scope.Valid() {
		return Reply{}, permission.ErrForbiddenOrMissing
	}
	id := strings.ToLower(in.ID)
	if !uuidShape.MatchString(id) {
		return Reply{}, invalid("id must be a uuid")
	}
	if err := validateText(in.Title, in.Tags); err != nil {
		return Reply{}, err
	}
	folderID, err := normalizeFolderID(in.FolderID)
	if err != nil {
		return Reply{}, err
	}
	canonical := in
	canonical.ID = id // the same uuid in another letter case is the same request
	canonical.FolderID = folderID
	hash, err := requestHash("POST", "/v1/notes", canonical)
	if err != nil {
		return Reply{}, err
	}
	var reply Reply
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if stored, err := begin(ctx, tx, scope.Actor(), key, hash); err != nil || stored != nil {
			if stored != nil {
				reply = *stored
			}
			return err
		}
		// Lock order: the folder first (a share lock keeps it from being binned until commit).
		if folderID != nil {
			if _, err := folders.AuthorizeTarget(ctx, tx, s.authz, scope, *folderID); err != nil {
				return err
			}
		}
		title, tags := "", []string{}
		if in.Title != nil {
			title = *in.Title
		}
		if in.Tags != nil {
			tags = *in.Tags
		}
		note, err := scanNote(tx.QueryRow(ctx,
			`INSERT INTO notes (id, owner_id, title, folder_id, tags) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5)
			 RETURNING `+noteColumns, id, scope.Actor(), title, folderID, tags))
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return ErrIDUnavailable // the id is taken; the owner is told below, outside this failed statement
		}
		if err != nil {
			return err
		}
		if _, err := changelog.AppendNote(ctx, tx, note.ID, changelog.KindUpsert, note.Version); err != nil {
			return err
		}
		reply = Reply{Status: http.StatusCreated, Result: Result{Note: note}}
		return finish(ctx, tx, scope.Actor(), key, note.ID, reply)
	})
	if errors.Is(err, ErrIDUnavailable) {
		// The failed insert aborted that transaction. Look again, outside it: the caller's own note
		// is a plain conflict, anything else (another account, or a purged id) reveals nothing.
		var owner string
		var purged bool
		qerr := s.pool.QueryRow(ctx, `SELECT owner_id::text, purged_at IS NOT NULL FROM notes WHERE id = $1::uuid`, id).Scan(&owner, &purged)
		if qerr == nil && owner == scope.Actor() && !purged {
			return Reply{}, ErrAlreadyExists
		}
		return Reply{}, ErrIDUnavailable
	}
	return reply, err
}

// Patch changes title, folder or tags of a live note. The last write in server order wins;
// Superseded is true when BaseVersion was not the version before this write.
func (s *Service) Patch(ctx context.Context, scope permission.Scope, noteID, key string, in PatchInput) (Reply, error) {
	if !scope.Valid() {
		return Reply{}, permission.ErrForbiddenOrMissing
	}
	if in.BaseVersion < 0 {
		return Reply{}, invalid("base_version must not be negative")
	}
	if err := validateText(in.Title, in.Tags); err != nil {
		return Reply{}, err
	}
	if in.FolderID != nil && in.ClearFolder {
		return Reply{}, invalid("folder_id is either a folder or null, not both")
	}
	folderID, err := normalizeFolderID(in.FolderID)
	if err != nil {
		return Reply{}, err
	}
	canonical := in
	canonical.FolderID = folderID
	hash, err := requestHash("PATCH", "/v1/notes/"+strings.ToLower(noteID), canonical)
	if err != nil {
		return Reply{}, err
	}
	var reply Reply
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		// The idempotency claim comes first: a replay must return the stored answer even if the
		// note has changed since.
		if stored, err := begin(ctx, tx, scope.Actor(), key, hash); err != nil || stored != nil {
			if stored != nil {
				reply = *stored
			}
			return err
		}
		// Lock order: the target folder first, then the note.
		if folderID != nil {
			if _, err := folders.AuthorizeTarget(ctx, tx, s.authz, scope, *folderID); err != nil {
				return err
			}
		}
		granted, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Write)
		if err != nil {
			return err
		}
		if !granted.Is(permission.Write) || !granted.HeldBy(tx) {
			return permission.ErrForbiddenOrMissing
		}
		// A recipient may change the title only: folders are per user and tags are the owner's (S4).
		if granted.Shared() && (folderID != nil || in.ClearFolder || in.Tags != nil) {
			return permission.ErrNotOwner
		}
		note, err := scanNote(tx.QueryRow(ctx,
			`UPDATE notes SET
			   title = COALESCE($2, title),
			   folder_id = CASE WHEN $3 THEN NULL ELSE COALESCE($4::uuid, folder_id) END,
			   tags = COALESCE($5, tags),
			   version = version + 1, updated_at = now()
			 WHERE id = $1::uuid RETURNING `+noteColumns,
			granted.NoteID(), in.Title, in.ClearFolder, folderID, in.Tags))
		if err != nil {
			return err
		}
		if _, err := changelog.AppendNote(ctx, tx, note.ID, changelog.KindUpsert, note.Version); err != nil {
			return err
		}
		reply = Reply{Status: http.StatusOK, Result: Result{Note: note.ViewFor(scope.Actor()), Superseded: in.BaseVersion != granted.Version()}}
		return finish(ctx, tx, scope.Actor(), key, note.ID, reply)
	})
	return reply, err
}

// ListResult is one page of the user's live notes.
type ListResult struct {
	Items     []Note  `json:"items"`
	NextAfter *string `json:"next_after"`
}

// List returns the scope's live notes, ordered by id, for the first full sync. after is the opaque
// cursor of the previous page.
func (s *Service) List(ctx context.Context, scope permission.Scope, limit int, after string) (ListResult, error) {
	if !scope.Valid() {
		return ListResult{}, permission.ErrForbiddenOrMissing
	}
	if limit < 1 || limit > 200 {
		return ListResult{}, invalid("limit must be 1 to 200")
	}
	afterID := "00000000-0000-0000-0000-000000000000"
	if after != "" {
		raw, err := base64.RawURLEncoding.DecodeString(after)
		if err != nil || !uuidShape.MatchString(string(raw)) {
			return ListResult{}, ErrBadCursor
		}
		afterID = strings.ToLower(string(raw))
	}
	// The caller's own live notes and the live notes shared with them through a valid share.
	rows, err := s.pool.Query(ctx,
		`SELECT `+noteColumns+` FROM notes n
		 WHERE n.deleted_at IS NULL AND n.id > $2::uuid AND `+accessibleSQL+`
		 ORDER BY n.id LIMIT $3`, scope.Actor(), afterID, limit+1)
	if err != nil {
		return ListResult{}, err
	}
	defer rows.Close()
	out := ListResult{Items: []Note{}}
	for rows.Next() {
		n, err := scanNote(rows)
		if err != nil {
			return ListResult{}, err
		}
		out.Items = append(out.Items, n.ViewFor(scope.Actor()))
	}
	if err := rows.Err(); err != nil {
		return ListResult{}, err
	}
	if len(out.Items) > limit {
		out.Items = out.Items[:limit]
		next := base64.RawURLEncoding.EncodeToString([]byte(out.Items[limit-1].ID))
		out.NextAfter = &next
	}
	return out, nil
}

// Get returns one live note the scope owns or holds a share of (as the list shows it). A note that
// is missing, in the trash, or not the caller's is ErrIDUnavailable, so the answers look the same.
func (s *Service) Get(ctx context.Context, scope permission.Scope, noteID string) (Note, error) {
	if !scope.Valid() {
		return Note{}, permission.ErrForbiddenOrMissing
	}
	id := strings.ToLower(noteID)
	if !uuidShape.MatchString(id) {
		return Note{}, ErrIDUnavailable
	}
	n, err := scanNote(s.pool.QueryRow(ctx,
		`SELECT `+noteColumns+` FROM notes n WHERE n.id = $2::uuid AND n.deleted_at IS NULL AND `+accessibleSQL,
		scope.Actor(), id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Note{}, ErrIDUnavailable
	}
	if err != nil {
		return Note{}, err
	}
	return n.ViewFor(scope.Actor()), nil
}

// DeleteOldIdempotencyKeys drops stored answers older than the cutoff and returns how many.
func (s *Service) DeleteOldIdempotencyKeys(ctx context.Context, olderThan time.Time) (int, error) {
	tag, err := s.pool.Exec(ctx, `DELETE FROM idempotency_keys WHERE created_at < $1`, olderThan)
	if err != nil {
		return 0, err
	}
	return int(tag.RowsAffected()), nil
}

// RequestHash, ClaimKey, StoreReply, NoteColumns and ScanNote let the lifecycle package (delete,
// restore, delete now, recovered copies) use the same idempotency keys and note shape.

// RequestHash identifies a request for idempotency (method, path and canonical body).
func RequestHash(method, path string, body any) ([]byte, error) {
	return requestHash(method, path, body)
}

// ClaimKey claims an idempotency key in tx: (nil, nil) means do the work, a reply means replay it.
func ClaimKey(ctx context.Context, tx pgx.Tx, userID, key string, hash []byte) (*Reply, error) {
	return begin(ctx, tx, userID, key, hash)
}

// StoreReply stores the answer under the key, in the same transaction as the change.
func StoreReply(ctx context.Context, tx pgx.Tx, userID, key, noteID string, reply Reply) error {
	return finish(ctx, tx, userID, key, noteID, reply)
}

// NoteColumns is the column list ScanNote reads.
const NoteColumns = noteColumns

// accessibleSQL is true for a note (alias n) that $1 owns or holds a valid share of: the share's
// team still has both the owner and the recipient (the same rule as the permission module).
const accessibleSQL = `(n.owner_id = $1::uuid OR EXISTS (
	SELECT 1 FROM shares sh
	JOIN team_members o ON o.team_id = sh.team_id AND o.user_id = n.owner_id
	JOIN team_members m ON m.team_id = sh.team_id AND m.user_id = sh.recipient_id
	WHERE sh.note_id = n.id AND sh.recipient_id = $1::uuid))`

// AccessibleSQL is the condition "note n is the caller's or validly shared with them" ($1 is the caller's id).
// The search over passages uses it, so it never sees a note List would not show.
const AccessibleSQL = accessibleSQL

// ScanNote reads a row of NoteColumns.
func ScanNote(row pgx.Row) (Note, error) { return scanNote(row) }
