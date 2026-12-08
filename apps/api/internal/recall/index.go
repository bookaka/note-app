package recall

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/bodysync"
	"note/api/internal/db"
	"note/api/internal/mdnote"
	"note/api/internal/permission"
)

// Indexer keeps the passages of every live note up to date, in the background. A note is read
// again a little after its last change (so typing is not indexed key by key), cut into passages,
// embedded, and its old passages are replaced in one transaction.
type Indexer struct {
	pool     *pgxpool.Pool
	body     *bodysync.Service
	emb      Embedder
	log      *slog.Logger
	debounce time.Duration
	now      func() time.Time

	mu      sync.Mutex
	retryAt map[string]time.Time // notes that failed: not tried again before this time
	warned  time.Time
}

// NewIndexer returns the indexer. debounce is how long a note must be unchanged before it is read.
func NewIndexer(pool *pgxpool.Pool, body *bodysync.Service, emb Embedder, log *slog.Logger, debounce time.Duration) *Indexer {
	return &Indexer{pool: pool, body: body, emb: emb, log: log, debounce: debounce, now: time.Now, retryAt: map[string]time.Time{}}
}

// Run indexes what is pending every interval until ctx ends. It is cheap when nothing changed (one
// indexed query).
func (x *Indexer) Run(ctx context.Context, interval time.Duration) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		for {
			n, err := x.IndexPending(ctx, 20)
			if err != nil || n == 0 {
				break
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// IndexPending indexes up to limit notes that are new or changed and returns how many it did. A
// service that is down is reported once a minute, not once a note.
func (x *Indexer) IndexPending(ctx context.Context, limit int) (int, error) {
	rows, err := x.pool.Query(ctx,
		`SELECT n.id::text, n.owner_id::text, n.version, n.title
		 FROM notes n LEFT JOIN note_index i ON i.note_id = n.id
		 WHERE n.deleted_at IS NULL AND n.purged_at IS NULL
		   AND (i.note_id IS NULL OR i.indexed_version < n.version OR i.model <> $1)
		   AND n.updated_at < $2
		 ORDER BY n.updated_at LIMIT $3`,
		x.emb.Model(), x.now().Add(-x.debounce), limit+len(x.failing()))
	if err != nil {
		return 0, err
	}
	type job struct {
		id, owner, title string
		version          int64
	}
	var jobs []job
	for rows.Next() {
		var j job
		if err := rows.Scan(&j.id, &j.owner, &j.version, &j.title); err != nil {
			rows.Close()
			return 0, err
		}
		jobs = append(jobs, j)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	done := 0
	for _, j := range jobs {
		if x.backingOff(j.id) {
			continue
		}
		err := x.IndexNote(ctx, j.id)
		switch {
		case err == nil:
			done++
			x.forget(j.id)
		case errors.Is(err, ErrUnavailable):
			x.warnOnce(err)
			return done, err // the service is down: stop, try again at the next tick
		case ctx.Err() != nil:
			return done, ctx.Err()
		default:
			x.failed(j.id)
			x.log.Warn("a note could not be indexed", "note_id", j.id, "error_class", fmt.Sprintf("%T", err))
		}
	}
	return done, nil
}

// IndexNote reads one note and replaces its passages. A note that is gone, in the trash or changed
// while it was being read is skipped (nil): the next round takes it.
func (x *Indexer) IndexNote(ctx context.Context, noteID string) error {
	var owner, title string
	var version int64
	err := x.pool.QueryRow(ctx,
		`SELECT owner_id::text, title, version FROM notes WHERE id = $1::uuid AND deleted_at IS NULL AND purged_at IS NULL`,
		noteID).Scan(&owner, &title, &version)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	scope, err := permission.ScopeFor(owner)
	if err != nil {
		return err
	}
	st, err := x.body.Read(ctx, scope, noteID) // version first, body second: the body is at least as new
	switch {
	case errors.Is(err, permission.ErrForbiddenOrMissing), errors.Is(err, permission.ErrDeleted), errors.Is(err, permission.ErrPurged):
		return nil
	case err != nil:
		return err
	}
	md, err := mdnote.ToMarkdown(st.Parts())
	if err != nil {
		md = "" // a body that cannot be read still leaves its title searchable
	}
	chunks := Split(title, md)
	vecs := [][]float32{}
	if len(chunks) > 0 {
		texts := make([]string, len(chunks))
		for i, c := range chunks {
			texts[i] = PassageText(title, c)
		}
		if vecs, err = x.emb.Embed(ctx, ForPassage, texts); err != nil {
			return err
		}
	}
	return db.InTx(ctx, x.pool, func(tx pgx.Tx) error {
		// FOR SHARE: a delete (which empties the passages by trigger) waits for this transaction.
		var current int64
		err := tx.QueryRow(ctx,
			`SELECT version FROM notes WHERE id = $1::uuid AND deleted_at IS NULL AND purged_at IS NULL FOR SHARE`,
			noteID).Scan(&current)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if current != version {
			// it changed while we worked; a body read after the version may already hold the change,
			// so keep what we have only when the version we read is still the current one
			return nil
		}
		if _, err := tx.Exec(ctx, `DELETE FROM note_chunks WHERE note_id = $1::uuid`, noteID); err != nil {
			return err
		}
		batch := &pgx.Batch{}
		for i, c := range chunks {
			batch.Queue(`INSERT INTO note_chunks (note_id, seq, title, heading, content, embedding) VALUES ($1::uuid, $2, $3, $4, $5, $6::vector)`,
				noteID, c.Seq, cutRunes(title, 500), cutRunes(c.Heading, 500), c.Content, vectorLiteral(vecs[i]))
		}
		batch.Queue(`INSERT INTO note_index (note_id, indexed_version, model, chunks) VALUES ($1::uuid, $2, $3, $4)
			ON CONFLICT (note_id) DO UPDATE SET indexed_version = EXCLUDED.indexed_version, model = EXCLUDED.model,
			chunks = EXCLUDED.chunks, indexed_at = now()`, noteID, version, x.emb.Model(), len(chunks))
		res := tx.SendBatch(ctx, batch)
		for range batch.Len() {
			if _, err := res.Exec(); err != nil {
				_ = res.Close()
				return err
			}
		}
		return res.Close()
	})
}

// Backlog returns how many live notes are waiting to be indexed (for diagnostics and tests).
func (x *Indexer) Backlog(ctx context.Context) (int, error) {
	var n int
	err := x.pool.QueryRow(ctx,
		`SELECT count(*) FROM notes n LEFT JOIN note_index i ON i.note_id = n.id
		 WHERE n.deleted_at IS NULL AND n.purged_at IS NULL
		   AND (i.note_id IS NULL OR i.indexed_version < n.version OR i.model <> $1)`, x.emb.Model()).Scan(&n)
	return n, err
}

func (x *Indexer) failing() []string {
	x.mu.Lock()
	defer x.mu.Unlock()
	out := make([]string, 0, len(x.retryAt))
	for id := range x.retryAt {
		out = append(out, id)
	}
	return out
}

func (x *Indexer) backingOff(id string) bool {
	x.mu.Lock()
	defer x.mu.Unlock()
	until, ok := x.retryAt[id]
	return ok && x.now().Before(until)
}

func (x *Indexer) failed(id string) {
	x.mu.Lock()
	defer x.mu.Unlock()
	x.retryAt[id] = x.now().Add(10 * time.Minute)
}

func (x *Indexer) forget(id string) {
	x.mu.Lock()
	defer x.mu.Unlock()
	delete(x.retryAt, id)
}

func (x *Indexer) warnOnce(err error) {
	x.mu.Lock()
	defer x.mu.Unlock()
	if x.now().Sub(x.warned) < time.Minute {
		return
	}
	x.warned = x.now()
	x.log.Warn("the embedding service did not answer; notes are indexed when it does",
		"detail", strings.TrimPrefix(err.Error(), ErrUnavailable.Error()+": "))
}
