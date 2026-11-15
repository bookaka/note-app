package bodysync

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/db"
	"note/api/internal/permission"
	"note/api/internal/yjs"
)

// ErrCompactionBlocked means the note's parts could not be merged (or the result is over the
// document limit); the note was marked with compaction_blocked_at and is skipped until an operator
// clears it. Reads and appends keep working on the uncompacted log.
var ErrCompactionBlocked = errors.New("bodysync: compaction blocked")

// CompactResult describes one compaction.
type CompactResult struct {
	Merged      int   // updates folded into the snapshot (0: nothing to do)
	UptoID      int64 // the snapshot now covers every update with id <= UptoID
	BytesBefore int64 // snapshot plus updates before
	BytesAfter  int   // the new snapshot
}

// Compactor merges a note's snapshot and updates into one new snapshot. One goroutine (Run) works
// through a queue fed by appends that cross a threshold and by the startup scan.
type Compactor struct {
	pool   *pgxpool.Pool
	authz  *permission.Authorizer
	engine yjs.Engine
	log    *slog.Logger

	queue  chan string
	mu     sync.Mutex
	queued map[string]bool
}

// NewCompactor returns a compactor with a queue of up to 1024 notes.
func NewCompactor(pool *pgxpool.Pool, authz *permission.Authorizer, engine yjs.Engine, log *slog.Logger) *Compactor {
	return &Compactor{pool: pool, authz: authz, engine: engine, log: log, queue: make(chan string, 1024), queued: map[string]bool{}}
}

// Enqueue asks for a note to be compacted. A note already waiting is not queued twice; when the
// queue is full the request is dropped (the next append or the next startup scan asks again).
func (c *Compactor) Enqueue(noteID string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.queued[noteID] {
		return
	}
	select {
	case c.queue <- noteID:
		c.queued[noteID] = true
	default:
		c.log.Warn("compaction queue full; request dropped")
	}
}

// Run compacts queued notes one at a time until ctx ends.
func (c *Compactor) Run(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case id := <-c.queue:
			c.mu.Lock()
			delete(c.queued, id)
			c.mu.Unlock()
			jobCtx, cancel := context.WithTimeout(ctx, time.Minute)
			res, err := c.CompactNote(jobCtx, id)
			cancel()
			switch {
			case errors.Is(err, ErrCompactionBlocked):
				c.log.Warn("compaction blocked for a note; it keeps working uncompacted", "note_id", id)
			case err != nil && !errors.Is(err, permission.ErrPurged) && !errors.Is(err, permission.ErrForbiddenOrMissing):
				c.log.Error("compaction failed", "note_id", id, "error_class", fmt.Sprintf("%T", err))
			case err == nil && res.Merged > 0:
				c.log.Info("note compacted", "note_id", id, "updates", res.Merged, "bytes_before", res.BytesBefore, "bytes_after", res.BytesAfter)
			}
		}
	}
}

// ScanOnStartup queues every note over a threshold (the queue lives in memory, so a restart
// forgets it) and returns how many were queued.
func (c *Compactor) ScanOnStartup(ctx context.Context) (int, error) {
	rows, err := c.pool.Query(ctx,
		`SELECT u.note_id::text FROM yjs_updates u JOIN notes n ON n.id = u.note_id
		 WHERE n.compaction_blocked_at IS NULL AND n.purged_at IS NULL
		 GROUP BY u.note_id
		 HAVING count(*) >= $1 OR sum(octet_length(u.data)) >= $2`, CompactAfterUpdates, CompactAfterBytes)
	if err != nil {
		return 0, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, id := range ids {
		c.Enqueue(id)
	}
	return len(ids), nil
}

// CompactNote merges the note's snapshot and every update into a new snapshot and deletes exactly
// the merged update rows, in one transaction under the note's lock: no append, purge or other
// compaction of the note can run in between, so nothing is lost and nothing is merged twice.
func (c *Compactor) CompactNote(ctx context.Context, noteID string) (CompactResult, error) {
	var res CompactResult
	blocked := false
	err := db.InTx(ctx, c.pool, func(tx pgx.Tx) error {
		g, err := c.authz.Maintain(ctx, tx, noteID)
		if err != nil {
			return err
		}
		if !g.Is(permission.Maintain) || !g.HeldBy(tx) {
			return permission.ErrForbiddenOrMissing
		}
		var isBlocked bool
		if err := tx.QueryRow(ctx, `SELECT compaction_blocked_at IS NOT NULL FROM notes WHERE id = $1::uuid`, g.NoteID()).Scan(&isBlocked); err != nil {
			return err
		}
		if isBlocked {
			return ErrCompactionBlocked
		}
		st, err := ReadLocked(ctx, tx, g)
		if err != nil {
			return err
		}
		if len(st.Updates) == 0 {
			return nil
		}
		parts := st.Parts()
		for _, p := range parts {
			res.BytesBefore += int64(len(p))
		}
		merged, mergeErr := c.engine.Merge(parts)
		if mergeErr != nil || len(merged) == 0 || len(merged) > MaxDocBytes {
			blocked = true
			_, err := tx.Exec(ctx, `UPDATE notes SET compaction_blocked_at = now() WHERE id = $1::uuid`, g.NoteID())
			return err // commit the mark; the log itself is left untouched
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO yjs_snapshots (note_id, data, upto_update_id, bytes, updated_at) VALUES ($1::uuid, $2, $3, $4, now())
			 ON CONFLICT (note_id) DO UPDATE SET data = EXCLUDED.data, upto_update_id = EXCLUDED.upto_update_id,
			   bytes = EXCLUDED.bytes, updated_at = now()`,
			g.NoteID(), merged, st.Head, len(merged)); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM yjs_updates WHERE note_id = $1::uuid AND id <= $2`, g.NoteID(), st.Head)
		if err != nil {
			return err
		}
		if int(tag.RowsAffected()) != len(st.Updates) {
			return fmt.Errorf("bodysync: compaction would delete %d rows but merged %d", tag.RowsAffected(), len(st.Updates))
		}
		res = CompactResult{Merged: len(st.Updates), UptoID: st.Head, BytesBefore: res.BytesBefore, BytesAfter: len(merged)}
		return nil
	})
	if err == nil && blocked {
		return CompactResult{}, ErrCompactionBlocked
	}
	return res, err
}
