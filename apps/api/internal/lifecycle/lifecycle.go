// Package lifecycle deletes, restores and purges notes: soft delete (restorable for 30 days),
// owner-only restore, "delete now", and the purge job. Every change runs under the permission
// module's grant (the note's advisory lock, then its row FOR UPDATE), so it serializes with
// appends, compaction and recovered copies of the same note, and ends with a change-log row.
//
// Purge is one routine used by "delete now" and the job: it deletes the note's Yjs updates and
// snapshot, its idempotency rows and its notices, blanks title, folder and tags, sets purged_at
// and appends a "purged" change row. The note row stays, so its owner is told "purged" (410)
// rather than "never existed", and the id can never be created again. Honest limit: deleted rows
// can remain in dead tuples until vacuum, in the write-ahead log and in backups (RI19).
package lifecycle

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/audit"
	"note/api/internal/bodysync"
	"note/api/internal/changelog"
	"note/api/internal/db"
	"note/api/internal/folders"
	"note/api/internal/notes"
	"note/api/internal/permission"
)

// RestoreWindow is how long a deleted note can be restored.
const RestoreWindow = 30 * 24 * time.Hour

// Notifier is told when a note stops being available (the live hub denies it to followers).
type Notifier interface {
	NoteGone(noteID string)
}

// Service is the lifecycle service.
type Service struct {
	pool  *pgxpool.Pool
	authz *permission.Authorizer
	body  *bodysync.Service
	audit *audit.Logger
	log   *slog.Logger

	mu   sync.RWMutex
	gone Notifier
}

// New returns the service. audit may be nil (no audit lines). body is used for recovered copies.
func New(pool *pgxpool.Pool, authz *permission.Authorizer, body *bodysync.Service, auditLog *audit.Logger, log *slog.Logger) *Service {
	return &Service{pool: pool, authz: authz, body: body, audit: auditLog, log: log}
}

// SetNotifier installs who is told about notes that are gone.
func (s *Service) SetNotifier(n Notifier) {
	s.mu.Lock()
	s.gone = n
	s.mu.Unlock()
}

func (s *Service) notifyGone(ids ...string) {
	s.mu.RLock()
	n := s.gone
	s.mu.RUnlock()
	if n == nil {
		return
	}
	for _, id := range ids {
		n.NoteGone(id)
	}
}

func noteOf(ctx context.Context, tx pgx.Tx, g permission.Granted) (notes.Note, error) {
	if !g.Valid() || !g.HeldBy(tx) {
		return notes.Note{}, permission.ErrForbiddenOrMissing
	}
	return notes.ScanNote(tx.QueryRow(ctx, `SELECT `+notes.NoteColumns+` FROM notes WHERE id = $1::uuid`, g.NoteID()))
}

// Delete soft-deletes the caller's note: it is hidden from lists, refuses edits, and can be
// restored for 30 days. deletedWith, when set, is the top folder of the trashed branch the note
// goes with (one of the caller's folders, live or binned; anything else is refused as invalid).
// Deleting a deleted note changes nothing and answers the same.
func (s *Service) Delete(ctx context.Context, scope permission.Scope, noteID, key string, deletedWith *string) (notes.Reply, error) {
	if !scope.Valid() {
		return notes.Reply{}, permission.ErrForbiddenOrMissing
	}
	var body any
	if deletedWith != nil {
		body = struct {
			DeletedWith string `json:"deleted_with"`
		}{strings.ToLower(*deletedWith)}
	}
	hash, err := notes.RequestHash("DELETE", "/v1/notes/"+strings.ToLower(noteID), body)
	if err != nil {
		return notes.Reply{}, err
	}
	var reply notes.Reply
	changed := false
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if stored, err := notes.ClaimKey(ctx, tx, scope.Actor(), key, hash); err != nil || stored != nil {
			if stored != nil {
				reply = *stored
			}
			return err
		}
		// The folder first, then the note (lock order).
		var with *string
		if deletedWith != nil {
			v, err := folders.CheckDeletedWith(ctx, tx, s.authz, scope, *deletedWith)
			if err != nil {
				return err
			}
			with = &v
		}
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Delete)
		if errors.Is(err, permission.ErrDeleted) {
			// Already deleted: answer with the note as it is. (The refusal took no lock; this grant
			// is the only one the transaction holds.)
			g, err = s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Restore)
			if err != nil {
				return err
			}
			note, err := noteOf(ctx, tx, g)
			if err != nil {
				return err
			}
			reply = notes.Reply{Status: http.StatusOK, Result: notes.Result{Note: note}}
			return notes.StoreReply(ctx, tx, scope.Actor(), key, g.NoteID(), reply)
		}
		if err != nil {
			return err
		}
		if !g.Is(permission.Delete) || !g.HeldBy(tx) {
			return permission.ErrForbiddenOrMissing
		}
		note, err := notes.ScanNote(tx.QueryRow(ctx,
			`UPDATE notes SET deleted_at = now(), purge_after = now() + make_interval(secs => $2),
			   deleted_with = $3::uuid, version = version + 1, updated_at = now()
			 WHERE id = $1::uuid RETURNING `+notes.NoteColumns, g.NoteID(), RestoreWindow.Seconds(), with))
		if err != nil {
			return err
		}
		if _, err := changelog.AppendNote(ctx, tx, g.NoteID(), changelog.KindTombstone, note.Version); err != nil {
			return err
		}
		changed = true
		reply = notes.Reply{Status: http.StatusOK, Result: notes.Result{Note: note}}
		return notes.StoreReply(ctx, tx, scope.Actor(), key, g.NoteID(), reply)
	})
	if err == nil && changed {
		s.notifyGone(strings.ToLower(noteID))
	}
	return reply, err
}

// Restore brings back the caller's deleted note with its text intact. A live note is answered as
// it is. A note past its restore window, or purged, is refused with permission.ErrPurged.
func (s *Service) Restore(ctx context.Context, scope permission.Scope, noteID, key string) (notes.Reply, error) {
	if !scope.Valid() {
		return notes.Reply{}, permission.ErrForbiddenOrMissing
	}
	hash, err := notes.RequestHash("POST", "/v1/notes/"+strings.ToLower(noteID)+"/restore", nil)
	if err != nil {
		return notes.Reply{}, err
	}
	var reply notes.Reply
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if stored, err := notes.ClaimKey(ctx, tx, scope.Actor(), key, hash); err != nil || stored != nil {
			if stored != nil {
				reply = *stored
			}
			return err
		}
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Restore)
		if err != nil {
			return err
		}
		if !g.Is(permission.Restore) || !g.HeldBy(tx) {
			return permission.ErrForbiddenOrMissing
		}
		var note notes.Note
		if !g.Deleted() {
			if note, err = noteOf(ctx, tx, g); err != nil {
				return err
			}
		} else {
			var expired bool
			var folder *string
			if err := tx.QueryRow(ctx, `SELECT purge_after <= now(), folder_id::text FROM notes WHERE id = $1::uuid`,
				g.NoteID()).Scan(&expired, &folder); err != nil {
				return err
			}
			if expired {
				return permission.ErrPurged // the purge job will remove it; it cannot come back
			}
			// A note whose folder is no longer one of the caller's live folders comes back at the top
			// level. (A lock-free look: a folder binned meanwhile leaves the note inside it, as any
			// note left in a folder that is binned on its own.)
			keepFolder := false
			if folder != nil {
				live, err := folders.LiveFolders(ctx, tx, scope, []string{*folder})
				if err != nil {
					return err
				}
				_, keepFolder = live[*folder]
			}
			note, err = notes.ScanNote(tx.QueryRow(ctx,
				`UPDATE notes SET deleted_at = NULL, purge_after = NULL, deleted_with = NULL,
				   folder_id = CASE WHEN $2 THEN folder_id ELSE NULL END,
				   version = version + 1, updated_at = now()
				 WHERE id = $1::uuid RETURNING `+notes.NoteColumns, g.NoteID(), keepFolder))
			if err != nil {
				return err
			}
			if _, err := changelog.AppendNote(ctx, tx, g.NoteID(), changelog.KindUpsert, note.Version); err != nil {
				return err
			}
		}
		reply = notes.Reply{Status: http.StatusOK, Result: notes.Result{Note: note}}
		return notes.StoreReply(ctx, tx, scope.Actor(), key, g.NoteID(), reply)
	})
	return reply, err
}

// DeleteNow purges the caller's note at once, live or deleted (irreversible). The answer is 204.
func (s *Service) DeleteNow(ctx context.Context, scope permission.Scope, noteID, key string) (notes.Reply, error) {
	if !scope.Valid() {
		return notes.Reply{}, permission.ErrForbiddenOrMissing
	}
	hash, err := notes.RequestHash("DELETE", "/v1/notes/"+strings.ToLower(noteID)+"/permanent", nil)
	if err != nil {
		return notes.Reply{}, err
	}
	var reply notes.Reply
	purged := ""
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if stored, err := notes.ClaimKey(ctx, tx, scope.Actor(), key, hash); err != nil || stored != nil {
			if stored != nil {
				reply = *stored
			}
			return err
		}
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Purge)
		if err != nil {
			return err
		}
		if err := purgeLocked(ctx, tx, g); err != nil {
			return err
		}
		purged = g.NoteID()
		reply = notes.Reply{Status: http.StatusNoContent}
		return notes.StoreReply(ctx, tx, scope.Actor(), key, g.NoteID(), reply)
	})
	if err == nil && purged != "" {
		s.audit.Event("note_deleted_now", map[string]string{"user_id": scope.Actor(), "note_id": purged})
		s.notifyGone(purged)
	}
	return reply, err
}

// purgeLocked is the single purge routine. It needs a Purge grant (delete now) or a Maintain grant
// (the job) held by tx.
func purgeLocked(ctx context.Context, tx pgx.Tx, g permission.Granted) error {
	if !(g.Is(permission.Purge) || g.Is(permission.Maintain)) || !g.HeldBy(tx) {
		return permission.ErrForbiddenOrMissing
	}
	// Everyone who saw the note learns it is gone; the shares go with it (S7).
	audience, err := changelog.NoteAudience(ctx, tx, g.NoteID())
	if err != nil {
		return err
	}
	for _, q := range purgeDeletes {
		if _, err := tx.Exec(ctx, q, g.NoteID()); err != nil {
			return err
		}
	}
	// Stored answers are the owner's only: another user's folder may share the id (ids of notes
	// and folders are separate).
	if _, err := tx.Exec(ctx, `DELETE FROM idempotency_keys WHERE note_id = $1::uuid AND user_id = $2::uuid`, g.NoteID(), g.Actor()); err != nil {
		return err
	}
	var version int64
	if err := tx.QueryRow(ctx,
		`UPDATE notes SET title = '', folder = '', folder_id = NULL, tags = '{}', purged_at = now(),
		   deleted_at = coalesce(deleted_at, now()), purge_after = coalesce(purge_after, now()),
		   version = version + 1, updated_at = now()
		 WHERE id = $1::uuid RETURNING version`, g.NoteID()).Scan(&version); err != nil {
		return err
	}
	for _, user := range audience {
		if _, err := changelog.Append(ctx, tx, user, g.NoteID(), changelog.KindPurged, version); err != nil {
			return err
		}
	}
	return nil
}

// purgeDeletes remove everything a purged note's content lives in. Each takes the note id.
var purgeDeletes = []string{
	`DELETE FROM yjs_updates WHERE note_id = $1::uuid`,
	`DELETE FROM yjs_snapshots WHERE note_id = $1::uuid`,
	`DELETE FROM notices WHERE note_id = $1::uuid`,
	`DELETE FROM shares WHERE note_id = $1::uuid`,
	// The attachment rows; their blobs are swept from storage once nothing points at them (P6, A7).
	`DELETE FROM attachments WHERE note_id = $1::uuid`,
	// Its history goes too (P10): a purged note keeps nothing.
	`DELETE FROM note_versions WHERE note_id = $1::uuid`,
	`DELETE FROM note_comments WHERE note_id = $1::uuid`,
	`DELETE FROM note_edit_sessions WHERE note_id = $1::uuid`,
}

// PurgeDue purges every deleted note whose restore window ended at now (the job passes database
// time; tests pass a fixed clock). It returns how many were purged and writes one audit line.
func (s *Service) PurgeDue(ctx context.Context, now time.Time) (int, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id::text FROM notes WHERE deleted_at IS NOT NULL AND purged_at IS NULL AND purge_after <= $1
		 ORDER BY purge_after, id LIMIT 500`, now)
	if err != nil {
		return 0, err
	}
	var due []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, err
		}
		due = append(due, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	var done []string
	for _, id := range due {
		purged := false
		err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
			g, err := s.authz.Maintain(ctx, tx, id)
			if err != nil {
				return err
			}
			// Look again under the lock: it may have been restored or purged meanwhile.
			var still bool
			if err := tx.QueryRow(ctx,
				`SELECT deleted_at IS NOT NULL AND purge_after <= $2 FROM notes WHERE id = $1::uuid`, g.NoteID(), now).Scan(&still); err != nil {
				return err
			}
			if !still {
				return nil
			}
			if err := purgeLocked(ctx, tx, g); err != nil {
				return err
			}
			purged = true
			return nil
		})
		switch {
		case errors.Is(err, permission.ErrPurged) || errors.Is(err, permission.ErrForbiddenOrMissing):
		case err != nil:
			s.log.Error("purge of a note failed", "note_id", id, "error_class", errClass(err))
		case purged:
			done = append(done, id)
		}
	}
	if len(done) > 0 {
		s.audit.Event("notes_purged", map[string]string{"count": strconv.Itoa(len(done)), "note_ids": strings.Join(done, ",")})
		s.notifyGone(done...)
	}
	// Folders after notes: a branch's notes are purged first, so only rows binned on their own are
	// moved to the top level.
	purgedFolders, err := folders.PurgeDue(ctx, s.pool, s.authz, now)
	if err != nil {
		s.log.Error("purge of a folder failed", "error_class", errClass(err))
	}
	if len(purgedFolders) > 0 {
		s.audit.Event("folders_purged", map[string]string{"count": strconv.Itoa(len(purgedFolders)), "folder_ids": strings.Join(purgedFolders, ",")})
	}
	return len(done) + len(purgedFolders), nil
}

// Pool is the service's database pool (for the purge job's other steps).
func (s *Service) Pool() *pgxpool.Pool { return s.pool }

// DatabaseNow reads the database clock (the purge job's "now" in production).
func (s *Service) DatabaseNow(ctx context.Context) (time.Time, error) {
	var now time.Time
	err := s.pool.QueryRow(ctx, `SELECT now()`).Scan(&now)
	return now, err
}

func errClass(err error) string {
	var pgErr interface{ SQLState() string }
	if errors.As(err, &pgErr) {
		return "pg " + pgErr.SQLState()
	}
	return "error"
}

// PurgeForReplay purges one note at once, whatever its state, for `api admin replay-audit` after
// a restore (a note deleted for good after the backup must not come back). It uses the background
// jobs' Maintain grant and the single purge routine; a purged or missing note reports false.
func PurgeForReplay(ctx context.Context, pool *pgxpool.Pool, authz *permission.Authorizer, noteID string) (bool, error) {
	purged := false
	err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
		g, err := authz.Maintain(ctx, tx, noteID)
		if err != nil {
			return err
		}
		if err := purgeLocked(ctx, tx, g); err != nil {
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
