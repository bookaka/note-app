// Package folders holds the folder service: create, patch (rename and move) and list, with
// client-chosen ids, server-assigned versions, idempotency keys and the change log, the same way
// notes work. Every function that touches a folder takes a permission.Scope and authorizes each
// folder through the permission module inside its transaction.
//
// The tree is kept free of cycles here (the database only refuses a folder that is its own
// parent): a move under a parent takes the per-owner lock pg_advisory_xact_lock(hashtext(owner_id))
// before anything else and then walks the new parent's ancestors, so two moves of one owner check
// one after the other and cannot close a loop between them. A parent must be the caller's own live
// folder; another user's, a missing and a binned one are refused with the same ErrUnavailable.
package folders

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

	"note/api/internal/audit"
	"note/api/internal/changelog"
	"note/api/internal/db"
	"note/api/internal/idempotency"
	"note/api/internal/permission"
)

// Errors the HTTP layer maps to contract error codes.
var (
	// ErrCycle: the move would put a folder under itself or one of its own subfolders.
	ErrCycle = errors.New("folders: the move would make a cycle")
	// ErrUnavailable: the folder something is put into is not the caller's live folder (another
	// user's, missing or binned; never distinguished).
	ErrUnavailable = errors.New("folders: folder unavailable")
	// ErrIDUnavailable: the id belongs to another account or was purged. It reveals nothing else.
	ErrIDUnavailable = errors.New("folders: id unavailable")
	// ErrAlreadyExists: the caller's own folder with that id exists.
	ErrAlreadyExists = errors.New("folders: folder already exists")
	// ErrIdempotencyMismatch: the key was used with a different request (the same value as the
	// notes service's, so a key is checked the same way everywhere).
	ErrIdempotencyMismatch = idempotency.ErrMismatch
	// ErrInvalid wraps a validation message safe to show.
	ErrInvalid = errors.New("folders: invalid")
	// ErrBadCursor: the list cursor is not one we issued.
	ErrBadCursor = errors.New("folders: bad cursor")
)

// MaxNameChars is the longest folder name in characters (also enforced by the database).
const MaxNameChars = 200

// Folder is a folder as the API shows it.
type Folder struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	ParentID    *string    `json:"parent_id"`
	Version     int64      `json:"version"`
	DeletedAt   *time.Time `json:"deleted_at"`
	PurgeAfter  *time.Time `json:"purge_after"`
	DeletedWith *string    `json:"deleted_with"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
}

// Result is the answer of a create or a patch.
type Result struct {
	Folder     Folder `json:"folder"`
	Superseded bool   `json:"superseded"`
}

// Reply is a result together with the HTTP status it was (or will be) sent with.
type Reply struct {
	Status int
	Result Result
	Replay bool // true when this is a stored answer to a repeated Idempotency-Key
}

// CreateInput is a create request. ParentID nil makes a top-level folder.
type CreateInput struct {
	ID       string
	Name     string
	ParentID *string
}

// PatchInput is a patch request. Name and ParentID change only when set; ClearParent moves the
// folder to the top level (it cannot be combined with ParentID).
type PatchInput struct {
	BaseVersion int64
	Name        *string
	ParentID    *string
	ClearParent bool
}

// ListResult is one page of the user's live folders.
type ListResult struct {
	Items     []Folder `json:"items"`
	NextAfter *string  `json:"next_after"`
}

// Service is the folder service.
type Service struct {
	pool  *pgxpool.Pool
	authz *permission.Authorizer
	audit *audit.Logger // nil: no audit lines (SetAudit)
	// afterCycleCheck, when set (tests only), runs after a move's cycle check and before its write.
	afterCycleCheck func()
}

// New returns a Service. pool may be nil in tests that never reach the database.
func New(pool *pgxpool.Pool, authz *permission.Authorizer) *Service {
	return &Service{pool: pool, authz: authz}
}

var uuidShape = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func invalid(msg string) error { return errors.Join(ErrInvalid, errors.New(msg)) }

// Message returns the safe validation message of an ErrInvalid error.
func Message(err error) string {
	parts := strings.Split(err.Error(), "\n")
	return parts[len(parts)-1]
}

func validName(name string) bool {
	n := utf8.RuneCountInString(name)
	return n >= 1 && n <= MaxNameChars && utf8.ValidString(name) && !strings.ContainsRune(name, 0)
}

// normalizeID lower-cases an optional id and checks its shape.
func normalizeID(id *string, field string) (*string, error) {
	if id == nil {
		return nil, nil
	}
	v := strings.ToLower(*id)
	if !uuidShape.MatchString(v) {
		return nil, invalid(field + " must be a uuid")
	}
	return &v, nil
}

const columns = `id::text, name, parent_id::text, version, deleted_at, purge_after, deleted_with::text, created_at, updated_at`

func scan(row pgx.Row) (Folder, error) {
	var f Folder
	err := row.Scan(&f.ID, &f.Name, &f.ParentID, &f.Version, &f.DeletedAt, &f.PurgeAfter, &f.DeletedWith, &f.CreatedAt, &f.UpdatedAt)
	// The driver gives times in the process's zone; every answer carries UTC ("Z").
	f.CreatedAt, f.UpdatedAt = f.CreatedAt.UTC(), f.UpdatedAt.UTC()
	f.DeletedAt, f.PurgeAfter = utcPtr(f.DeletedAt), utcPtr(f.PurgeAfter)
	return f, err
}

func utcPtr(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

// claim claims the idempotency key; a stored answer comes back as a replayed Reply.
func claim(ctx context.Context, tx pgx.Tx, userID, key string, hash []byte) (*Reply, error) {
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

// AuthorizeTarget checks, inside tx, that folderID is the scope's own live folder, so a note or a
// folder may be put into it. It takes a Read grant: the share lock keeps the folder from being
// binned or purged (both take the row FOR UPDATE) until tx ends, and nothing about the folder
// itself changes, so a write lock would only serialize more. Another user's, a missing, a binned
// and a purged folder all give ErrUnavailable. Lock order: callers authorize folders before notes,
// several folders in id order (see the permission package).
func AuthorizeTarget(ctx context.Context, tx pgx.Tx, authz *permission.Authorizer, scope permission.Scope, folderID string) (permission.FolderGranted, error) {
	if !scope.Valid() {
		return permission.FolderGranted{}, permission.ErrForbiddenOrMissing
	}
	g, err := authz.AuthorizeFolder(ctx, tx, scope.Actor(), folderID, permission.Read)
	switch {
	case errors.Is(err, permission.ErrForbiddenOrMissing), errors.Is(err, permission.ErrDeleted), errors.Is(err, permission.ErrPurged):
		return permission.FolderGranted{}, ErrUnavailable
	case err != nil:
		return permission.FolderGranted{}, err
	}
	if !g.Is(permission.Read) || !g.HeldBy(tx) {
		return permission.FolderGranted{}, ErrUnavailable
	}
	return g, nil
}

// Create makes a folder with a client-chosen id, at the top level or inside the caller's own live
// folder ParentID.
func (s *Service) Create(ctx context.Context, scope permission.Scope, key string, in CreateInput) (Reply, error) {
	if !scope.Valid() {
		return Reply{}, permission.ErrForbiddenOrMissing
	}
	id := strings.ToLower(in.ID)
	if !uuidShape.MatchString(id) {
		return Reply{}, invalid("id must be a uuid")
	}
	if !validName(in.Name) {
		return Reply{}, invalid("name must be 1 to 200 characters of valid text")
	}
	parent, err := normalizeID(in.ParentID, "parent_id")
	if err != nil {
		return Reply{}, err
	}
	// The same uuids in another letter case are the same request.
	hash, err := idempotency.Hash("POST", "/v1/folders", CreateInput{ID: id, Name: in.Name, ParentID: parent})
	if err != nil {
		return Reply{}, err
	}
	var reply Reply
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if stored, err := claim(ctx, tx, scope.Actor(), key, hash); err != nil || stored != nil {
			if stored != nil {
				reply = *stored
			}
			return err
		}
		// A new folder has no children, so creating one cannot make a cycle: no owner lock.
		if parent != nil {
			if _, err := AuthorizeTarget(ctx, tx, s.authz, scope, *parent); err != nil {
				return err
			}
		}
		folder, err := scan(tx.QueryRow(ctx,
			`INSERT INTO folders (id, owner_id, parent_id, name) VALUES ($1::uuid, $2::uuid, $3::uuid, $4)
			 RETURNING `+columns, id, scope.Actor(), parent, in.Name))
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return ErrIDUnavailable // the id is taken; the owner is told below, outside this failed statement
		}
		if err != nil {
			return err
		}
		if _, err := changelog.AppendFolder(ctx, tx, scope.Actor(), folder.ID, changelog.KindUpsert, folder.Version); err != nil {
			return err
		}
		reply = Reply{Status: http.StatusCreated, Result: Result{Folder: folder}}
		return idempotency.Store(ctx, tx, scope.Actor(), key, folder.ID, reply.Status, reply.Result)
	})
	if errors.Is(err, ErrIDUnavailable) {
		// The failed insert aborted that transaction. Look again, outside it: the caller's own live
		// folder is a plain conflict, anything else (another account, a purged id) reveals nothing.
		var owner string
		var purged bool
		qerr := s.pool.QueryRow(ctx, `SELECT owner_id::text, purged_at IS NOT NULL FROM folders WHERE id = $1::uuid`, id).Scan(&owner, &purged)
		if qerr == nil && owner == scope.Actor() && !purged {
			return Reply{}, ErrAlreadyExists
		}
		return Reply{}, ErrIDUnavailable
	}
	return reply, err
}

// Patch renames and/or moves a live folder. The last write in server order wins; Superseded is
// true when BaseVersion was not the version before this write.
func (s *Service) Patch(ctx context.Context, scope permission.Scope, folderID, key string, in PatchInput) (Reply, error) {
	if !scope.Valid() {
		return Reply{}, permission.ErrForbiddenOrMissing
	}
	if in.BaseVersion < 0 {
		return Reply{}, invalid("base_version must not be negative")
	}
	if in.Name != nil && !validName(*in.Name) {
		return Reply{}, invalid("name must be 1 to 200 characters of valid text")
	}
	if in.ParentID != nil && in.ClearParent {
		return Reply{}, invalid("parent_id is either a folder or null, not both")
	}
	parent, err := normalizeID(in.ParentID, "parent_id")
	if err != nil {
		return Reply{}, err
	}
	target := strings.ToLower(folderID)
	canonical := in
	canonical.ParentID = parent
	hash, err := idempotency.Hash("PATCH", "/v1/folders/"+target, canonical)
	if err != nil {
		return Reply{}, err
	}
	var reply Reply
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		// The idempotency claim comes first: a replay returns the stored answer even if the
		// folder has changed since.
		if stored, err := claim(ctx, tx, scope.Actor(), key, hash); err != nil || stored != nil {
			if stored != nil {
				reply = *stored
			}
			return err
		}
		if parent != nil {
			// Every move under a parent of this owner checks for cycles one at a time. The lock is
			// taken before any folder lock, by moves only, so it cannot deadlock with them. It is
			// keyed by the caller, never by the folder's owner, so it reveals nothing to a stranger.
			if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, scope.Actor()); err != nil {
				return err
			}
		}
		// Folders are authorized in id order: the folder itself (Write) and its new parent (Read).
		var granted permission.FolderGranted
		authorizeSelf := func() error {
			g, err := s.authz.AuthorizeFolder(ctx, tx, scope.Actor(), folderID, permission.Write)
			if err != nil {
				return err
			}
			if !g.Is(permission.Write) || !g.HeldBy(tx) {
				return permission.ErrForbiddenOrMissing
			}
			granted = g
			return nil
		}
		switch {
		case parent == nil:
			if err := authorizeSelf(); err != nil {
				return err
			}
		case *parent == target:
			if err := authorizeSelf(); err != nil {
				return err
			}
			return ErrCycle
		case *parent < target:
			if _, err := AuthorizeTarget(ctx, tx, s.authz, scope, *parent); err != nil {
				return err
			}
			if err := authorizeSelf(); err != nil {
				return err
			}
		default:
			if err := authorizeSelf(); err != nil {
				return err
			}
			if _, err := AuthorizeTarget(ctx, tx, s.authz, scope, *parent); err != nil {
				return err
			}
		}
		if parent != nil {
			if err := checkNoCycle(ctx, tx, scope.Actor(), granted.FolderID(), *parent); err != nil {
				return err
			}
			if s.afterCycleCheck != nil {
				s.afterCycleCheck()
			}
		}
		folder, err := scan(tx.QueryRow(ctx,
			`UPDATE folders SET
			   name = COALESCE($2, name),
			   parent_id = CASE WHEN $3 THEN NULL ELSE COALESCE($4::uuid, parent_id) END,
			   version = version + 1, updated_at = now()
			 WHERE id = $1::uuid RETURNING `+columns,
			granted.FolderID(), in.Name, in.ClearParent, parent))
		if err != nil {
			return err
		}
		if _, err := changelog.AppendFolder(ctx, tx, scope.Actor(), folder.ID, changelog.KindUpsert, folder.Version); err != nil {
			return err
		}
		reply = Reply{Status: http.StatusOK, Result: Result{Folder: folder, Superseded: in.BaseVersion != granted.Version()}}
		return idempotency.Store(ctx, tx, scope.Actor(), key, folder.ID, reply.Status, reply.Result)
	})
	return reply, err
}

// checkNoCycle refuses to put folder under parent when folder is parent or one of its ancestors.
// It runs under the per-owner lock, after both folders are locked; under READ COMMITTED the query
// sees every move that committed before the lock was granted. UNION (not UNION ALL) ends the walk
// even on a loop that is already there.
func checkNoCycle(ctx context.Context, tx pgx.Tx, owner, folder, parent string) error {
	var loops bool
	if err := tx.QueryRow(ctx,
		`WITH RECURSIVE up (id, parent_id) AS (
		   SELECT id, parent_id FROM folders WHERE id = $1::uuid AND owner_id = $3::uuid
		   UNION
		   SELECT f.id, f.parent_id FROM folders f JOIN up ON f.id = up.parent_id WHERE f.owner_id = $3::uuid
		 )
		 SELECT EXISTS (SELECT 1 FROM up WHERE id = $2::uuid)`, parent, folder, owner).Scan(&loops); err != nil {
		return err
	}
	if loops {
		return ErrCycle
	}
	return nil
}

// List returns the scope's live folders, ordered by id, for the first full sync. after is the
// opaque cursor of the previous page.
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
	rows, err := s.pool.Query(ctx,
		`SELECT `+columns+` FROM folders
		 WHERE owner_id = $1::uuid AND deleted_at IS NULL AND id > $2::uuid
		 ORDER BY id LIMIT $3`, scope.Actor(), afterID, limit+1)
	if err != nil {
		return ListResult{}, err
	}
	defer rows.Close()
	out := ListResult{Items: []Folder{}}
	for rows.Next() {
		f, err := scan(rows)
		if err != nil {
			return ListResult{}, err
		}
		out.Items = append(out.Items, f)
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

// Querier is what LiveFolders needs; a transaction satisfies it.
type Querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// LiveFolders returns those of ids that are the scope's live folders, by id, as they are now (for
// the change feed, read in the feed's snapshot). Other users' folders and binned ones are left out.
func LiveFolders(ctx context.Context, q Querier, scope permission.Scope, ids []string) (map[string]Folder, error) {
	return foldersWhere(ctx, q, scope, ids, `deleted_at IS NULL`)
}

// BinnedFolders returns those of ids that are the scope's folders in the trash now (deleted, not
// purged), by id, for the feed's tombstone rows.
func BinnedFolders(ctx context.Context, q Querier, scope permission.Scope, ids []string) (map[string]Folder, error) {
	return foldersWhere(ctx, q, scope, ids, `deleted_at IS NOT NULL AND purged_at IS NULL`)
}

// foldersWhere reads the scope's folders among ids that match state (a constant of this package).
func foldersWhere(ctx context.Context, q Querier, scope permission.Scope, ids []string, state string) (map[string]Folder, error) {
	if !scope.Valid() {
		return nil, permission.ErrForbiddenOrMissing
	}
	out := map[string]Folder{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := q.Query(ctx,
		`SELECT `+columns+` FROM folders WHERE owner_id = $1::uuid AND `+state+` AND id = ANY($2::uuid[])`,
		scope.Actor(), ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		f, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out[f.ID] = f
	}
	return out, rows.Err()
}
