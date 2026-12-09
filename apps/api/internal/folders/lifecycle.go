package folders

// Folder lifecycle: soft delete (restorable for 30 days), owner-only restore, "delete now" and the
// purge job, the same way notes work (see the lifecycle package). Delete and restore are per item:
// deleting a folder bins that folder only; the app sends one request per folder and note of a
// trashed branch, each with deleted_with = the branch's top folder, so other devices can show the
// branch as one trash item.
//
// Purging a folder keeps its row (its id can never be used again) but blanks its name, and moves
// every row that still points at it (subfolders and notes not purged with it, live or binned on
// their own) to the top level with one change row each, so no row points at a purged folder.
//
// Locks: the folder first, then its subfolders (id order), then its notes (id order), following the
// package-wide order (folders before notes). A subfolder with a smaller id than its parent is locked
// out of id order; a concurrent request locking the two the other way round is a detected deadlock
// (40P01), retried by the client or by the next job run.

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/audit"
	"note/api/internal/changelog"
	"note/api/internal/db"
	"note/api/internal/idempotency"
	"note/api/internal/permission"
)

// RestoreWindow is how long a deleted folder can be restored (the same as notes).
const RestoreWindow = 30 * 24 * time.Hour

// SetAudit installs the audit log for "delete now" (nil: no audit lines).
func (s *Service) SetAudit(l *audit.Logger) { s.audit = l }

// CheckDeletedWith checks, inside tx, that id names one of the scope's own folders, live or binned
// (the top folder of a branch is often binned before the rest of it). It returns the id in lower
// case; anything else (another user's, a missing, a purged folder, a malformed id) is ErrInvalid,
// never told apart. A live folder is share-locked until tx ends; call it before locking notes.
func CheckDeletedWith(ctx context.Context, tx pgx.Tx, authz *permission.Authorizer, scope permission.Scope, id string) (string, error) {
	if !scope.Valid() {
		return "", permission.ErrForbiddenOrMissing
	}
	refused := invalid("deleted_with must be one of your folders")
	v := strings.ToLower(id)
	if !uuidShape.MatchString(v) {
		return "", refused
	}
	g, err := authz.AuthorizeFolder(ctx, tx, scope.Actor(), v, permission.Read)
	switch {
	case errors.Is(err, permission.ErrDeleted):
		return v, nil // the owner's binned folder (the permission module tells only the owner)
	case errors.Is(err, permission.ErrForbiddenOrMissing), errors.Is(err, permission.ErrPurged):
		return "", refused
	case err != nil:
		return "", err
	}
	if !g.Is(permission.Read) || !g.HeldBy(tx) {
		return "", refused
	}
	return v, nil
}

// Delete soft-deletes the caller's folder (only that folder). deletedWith, when set, is the top
// folder of the trashed branch (this folder itself for the top). Deleting a deleted folder changes
// nothing and answers the folder as it is.
func (s *Service) Delete(ctx context.Context, scope permission.Scope, folderID, key string, deletedWith *string) (Reply, error) {
	if !scope.Valid() {
		return Reply{}, permission.ErrForbiddenOrMissing
	}
	target := strings.ToLower(folderID)
	var body any
	if deletedWith != nil {
		body = struct {
			DeletedWith string `json:"deleted_with"`
		}{strings.ToLower(*deletedWith)}
	}
	hash, err := idempotency.Hash("DELETE", "/v1/folders/"+target, body)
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
		var with *string
		checkWith := func() error {
			if deletedWith == nil {
				return nil
			}
			v, err := CheckDeletedWith(ctx, tx, s.authz, scope, *deletedWith)
			if err != nil {
				return err
			}
			with = &v
			return nil
		}
		var g permission.FolderGranted
		authorizeSelf := func() error {
			var err error
			g, err = s.authz.AuthorizeFolder(ctx, tx, scope.Actor(), folderID, permission.Delete)
			return err
		}
		// Folders in id order: deleted_with (share lock) and the folder itself (write lock).
		var selfErr error
		if deletedWith != nil && strings.ToLower(*deletedWith) < target {
			if err := checkWith(); err != nil {
				return err
			}
			selfErr = authorizeSelf()
		} else {
			selfErr = authorizeSelf()
			if selfErr == nil || errors.Is(selfErr, permission.ErrDeleted) {
				if err := checkWith(); err != nil {
					return err
				}
			}
		}
		if errors.Is(selfErr, permission.ErrDeleted) {
			// Already deleted: answer with the folder as it is (the refusal took no lock, and only
			// the owner is told ErrDeleted).
			folder, err := scan(tx.QueryRow(ctx, `SELECT `+columns+` FROM folders WHERE id = $1::uuid AND owner_id = $2::uuid`, target, scope.Actor()))
			if err != nil {
				return err
			}
			reply = Reply{Status: http.StatusOK, Result: Result{Folder: folder}}
			return idempotency.Store(ctx, tx, scope.Actor(), key, folder.ID, reply.Status, reply.Result)
		}
		if selfErr != nil {
			return selfErr
		}
		if !g.Is(permission.Delete) || !g.HeldBy(tx) {
			return permission.ErrForbiddenOrMissing
		}
		folder, err := scan(tx.QueryRow(ctx,
			`UPDATE folders SET deleted_at = now(), purge_after = now() + make_interval(secs => $2),
			   deleted_with = $3::uuid, version = version + 1, updated_at = now()
			 WHERE id = $1::uuid RETURNING `+columns, g.FolderID(), RestoreWindow.Seconds(), with))
		if err != nil {
			return err
		}
		if _, err := changelog.AppendFolder(ctx, tx, g.Actor(), folder.ID, changelog.KindTombstone, folder.Version); err != nil {
			return err
		}
		reply = Reply{Status: http.StatusOK, Result: Result{Folder: folder}}
		return idempotency.Store(ctx, tx, scope.Actor(), key, folder.ID, reply.Status, reply.Result)
	})
	return reply, err
}

// Restore brings back the caller's deleted folder. Its parent, if no longer one of the caller's
// live folders, is dropped: the folder comes back at the top level. A live folder is answered as it
// is; one past its restore window, or purged, is refused with permission.ErrPurged.
func (s *Service) Restore(ctx context.Context, scope permission.Scope, folderID, key string) (Reply, error) {
	if !scope.Valid() {
		return Reply{}, permission.ErrForbiddenOrMissing
	}
	hash, err := idempotency.Hash("POST", "/v1/folders/"+strings.ToLower(folderID)+"/restore", nil)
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
		g, err := s.authz.AuthorizeFolder(ctx, tx, scope.Actor(), folderID, permission.Restore)
		if err != nil {
			return err
		}
		if !g.Is(permission.Restore) || !g.HeldBy(tx) {
			return permission.ErrForbiddenOrMissing
		}
		var folder Folder
		if !g.Deleted() {
			if folder, err = scan(tx.QueryRow(ctx, `SELECT `+columns+` FROM folders WHERE id = $1::uuid`, g.FolderID())); err != nil {
				return err
			}
		} else {
			var expired bool
			var parent *string
			if err := tx.QueryRow(ctx, `SELECT purge_after <= now(), parent_id::text FROM folders WHERE id = $1::uuid`,
				g.FolderID()).Scan(&expired, &parent); err != nil {
				return err
			}
			if expired {
				return permission.ErrPurged // the purge job will remove it; it cannot come back
			}
			keepParent := false
			if parent != nil {
				live, err := LiveFolders(ctx, tx, scope, []string{*parent})
				if err != nil {
					return err
				}
				_, keepParent = live[*parent]
			}
			folder, err = scan(tx.QueryRow(ctx,
				`UPDATE folders SET deleted_at = NULL, purge_after = NULL, deleted_with = NULL,
				   parent_id = CASE WHEN $2 THEN parent_id ELSE NULL END,
				   version = version + 1, updated_at = now()
				 WHERE id = $1::uuid RETURNING `+columns, g.FolderID(), keepParent))
			if err != nil {
				return err
			}
			if _, err := changelog.AppendFolder(ctx, tx, g.Actor(), folder.ID, changelog.KindUpsert, folder.Version); err != nil {
				return err
			}
		}
		reply = Reply{Status: http.StatusOK, Result: Result{Folder: folder}}
		return idempotency.Store(ctx, tx, scope.Actor(), key, folder.ID, reply.Status, reply.Result)
	})
	return reply, err
}

// DeleteNow purges the caller's folder at once, live or deleted (irreversible). The answer is 204.
func (s *Service) DeleteNow(ctx context.Context, scope permission.Scope, folderID, key string) (Reply, error) {
	if !scope.Valid() {
		return Reply{}, permission.ErrForbiddenOrMissing
	}
	hash, err := idempotency.Hash("DELETE", "/v1/folders/"+strings.ToLower(folderID)+"/permanent", nil)
	if err != nil {
		return Reply{}, err
	}
	var reply Reply
	purged := ""
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if stored, err := claim(ctx, tx, scope.Actor(), key, hash); err != nil || stored != nil {
			if stored != nil {
				reply = *stored
			}
			return err
		}
		g, err := s.authz.AuthorizeFolder(ctx, tx, scope.Actor(), folderID, permission.Purge)
		if err != nil {
			return err
		}
		if err := purgeLocked(ctx, tx, s.authz, g); err != nil {
			return err
		}
		purged = g.FolderID()
		reply = Reply{Status: http.StatusNoContent}
		return idempotency.Store(ctx, tx, scope.Actor(), key, g.FolderID(), reply.Status, reply.Result)
	})
	if err == nil && purged != "" {
		s.audit.Event("folder_deleted_now", map[string]string{"user_id": scope.Actor(), "folder_id": purged})
	}
	return reply, err
}

// purgeLocked is the single folder purge routine. It needs a Purge grant (delete now) or a
// Maintain grant (the job) held by tx.
func purgeLocked(ctx context.Context, tx pgx.Tx, authz *permission.Authorizer, g permission.FolderGranted) error {
	if !(g.Is(permission.Purge) || g.Is(permission.Maintain)) || !g.HeldBy(tx) {
		return permission.ErrForbiddenOrMissing
	}
	id := g.FolderID()
	// Stored answers of the folder's requests hold its name.
	if _, err := tx.Exec(ctx, `DELETE FROM idempotency_keys WHERE note_id = $1::uuid AND user_id = $2::uuid`, id, g.Actor()); err != nil {
		return err
	}
	// Subfolders not purged with it move to the top level.
	children, err := idsOf(ctx, tx, `SELECT id::text FROM folders WHERE parent_id = $1::uuid AND purged_at IS NULL ORDER BY id`, id)
	if err != nil {
		return err
	}
	for _, child := range children {
		cg, err := authz.MaintainFolder(ctx, tx, child)
		if errors.Is(err, permission.ErrPurged) || errors.Is(err, permission.ErrForbiddenOrMissing) {
			continue
		}
		if err != nil {
			return err
		}
		var version int64
		var deleted bool
		err = tx.QueryRow(ctx,
			`UPDATE folders SET parent_id = NULL, version = version + 1, updated_at = now()
			 WHERE id = $1::uuid AND parent_id = $2::uuid RETURNING version, deleted_at IS NOT NULL`, cg.FolderID(), id).Scan(&version, &deleted)
		if errors.Is(err, pgx.ErrNoRows) {
			continue // moved elsewhere while we waited for the lock
		}
		if err != nil {
			return err
		}
		if _, err := changelog.AppendFolder(ctx, tx, cg.Actor(), cg.FolderID(), kindFor(deleted), version); err != nil {
			return err
		}
	}
	// Notes not purged with it move to the top level.
	notes, err := idsOf(ctx, tx, `SELECT id::text FROM notes WHERE folder_id = $1::uuid AND purged_at IS NULL ORDER BY id`, id)
	if err != nil {
		return err
	}
	for _, note := range notes {
		ng, err := authz.Maintain(ctx, tx, note)
		if errors.Is(err, permission.ErrPurged) || errors.Is(err, permission.ErrForbiddenOrMissing) {
			continue
		}
		if err != nil {
			return err
		}
		var version int64
		var deleted bool
		err = tx.QueryRow(ctx,
			`UPDATE notes SET folder_id = NULL, version = version + 1, updated_at = now()
			 WHERE id = $1::uuid AND folder_id = $2::uuid AND purged_at IS NULL RETURNING version, deleted_at IS NOT NULL`,
			ng.NoteID(), id).Scan(&version, &deleted)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if _, err := changelog.AppendNote(ctx, tx, ng.NoteID(), kindFor(deleted), version); err != nil {
			return err
		}
	}
	// Purged rows that still point at it (no content, no change row) let go of it too.
	if _, err := tx.Exec(ctx, `UPDATE folders SET parent_id = NULL WHERE parent_id = $1::uuid`, id); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE notes SET folder_id = NULL WHERE folder_id = $1::uuid`, id); err != nil {
		return err
	}
	var version int64
	if err := tx.QueryRow(ctx,
		`UPDATE folders SET name = '', parent_id = NULL, purged_at = now(),
		   deleted_at = coalesce(deleted_at, now()), purge_after = coalesce(purge_after, now()),
		   version = version + 1, updated_at = now()
		 WHERE id = $1::uuid RETURNING version`, id).Scan(&version); err != nil {
		return err
	}
	_, err = changelog.AppendFolder(ctx, tx, g.Actor(), id, changelog.KindPurged, version)
	return err
}

// kindFor is the change kind of a row moved by a purge: a binned row stays a tombstone.
func kindFor(deleted bool) string {
	if deleted {
		return changelog.KindTombstone
	}
	return changelog.KindUpsert
}

func idsOf(ctx context.Context, tx pgx.Tx, sql string, args ...any) ([]string, error) {
	rows, err := tx.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// PurgeDue purges every deleted folder whose restore window ended at now (the job passes database
// time; tests pass a fixed clock), at most 500 per call, each in its own transaction. It returns
// the ids it purged. Run it after the notes' purge, so a branch's notes are gone first and only
// rows binned on their own are moved to the top level.
func PurgeDue(ctx context.Context, pool *pgxpool.Pool, authz *permission.Authorizer, now time.Time) ([]string, error) {
	rows, err := pool.Query(ctx,
		`SELECT id::text FROM folders WHERE deleted_at IS NOT NULL AND purged_at IS NULL AND purge_after <= $1
		 ORDER BY purge_after, id LIMIT 500`, now)
	if err != nil {
		return nil, err
	}
	var due []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		due = append(due, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	var done []string
	var firstErr error
	for _, id := range due {
		purged := false
		err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
			g, err := authz.MaintainFolder(ctx, tx, id)
			if err != nil {
				return err
			}
			// Look again under the lock: it may have been restored or purged meanwhile.
			var still bool
			if err := tx.QueryRow(ctx,
				`SELECT deleted_at IS NOT NULL AND purge_after <= $2 FROM folders WHERE id = $1::uuid`, g.FolderID(), now).Scan(&still); err != nil {
				return err
			}
			if !still {
				return nil
			}
			if err := purgeLocked(ctx, tx, authz, g); err != nil {
				return err
			}
			purged = true
			return nil
		})
		switch {
		case errors.Is(err, permission.ErrPurged) || errors.Is(err, permission.ErrForbiddenOrMissing):
		case err != nil:
			if firstErr == nil {
				firstErr = errors.Join(errors.New("purge of folder "+id+" failed (one of "+strconv.Itoa(len(due))+")"), err)
			}
		case purged:
			done = append(done, id)
		}
	}
	return done, firstErr
}

// PurgeForReplay purges one folder at once, whatever its state, for `api admin replay-audit` after
// a restore. It uses the Maintain grant and the single purge routine; a purged or missing folder
// reports false.
func PurgeForReplay(ctx context.Context, pool *pgxpool.Pool, authz *permission.Authorizer, folderID string) (bool, error) {
	purged := false
	err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
		g, err := authz.MaintainFolder(ctx, tx, folderID)
		if err != nil {
			return err
		}
		if err := purgeLocked(ctx, tx, authz, g); err != nil {
			return err
		}
		purged = true
		return nil
	})
	if errors.Is(err, permission.ErrPurged) || errors.Is(err, permission.ErrForbiddenOrMissing) {
		return false, nil
	}
	return purged, err
}
