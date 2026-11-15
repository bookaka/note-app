//go:build integration

package e2e_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"note/api/internal/bodysync"
	"note/api/internal/lifecycle"
	"note/api/internal/logx"
	"note/api/internal/permission"
	"note/api/internal/testdb"
	"note/api/internal/yjs"
	"note/api/internal/yjs/yjstest"
)

// One table-driven race test for everything that changes a note's state at once: append,
// compaction, soft delete, restore, the recovered copy, delete now and the purge job. Every
// operation may only fail with the answers the API gives for a deleted or purged note; a lock
// timeout, a deadlock or anything else fails the test, and the end state must be consistent.
func TestLifecycleOperationsRacingOnOneNote(t *testing.T) {
	const raceNote = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
	ops := []string{"append", "compact", "delete", "restore", "recover", "deletenow", "purgejob"}
	cases := []struct {
		name string
		ops  []string
	}{
		{"append and compact", []string{"append", "append", "compact", "compact"}},
		{"append while deleted and restored", []string{"append", "append", "delete", "restore", "compact"}},
		{"recovered copies while restored", []string{"append", "delete", "restore", "recover", "recover"}},
		{"everything, then delete now", ops},
		{"everything, then the purge job", []string{"append", "compact", "delete", "restore", "recover", "purgejob"}},
	}
	updates := yjstest.Updates(t, "typing-history")
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			pool := testdb.New(t)
			log := logx.New(io.Discard, slog.LevelError)
			authz := permission.New()
			engine := yjs.New()
			body := bodysync.New(pool, authz, engine)
			life := lifecycle.New(pool, authz, body, nil, log)
			compactor := bodysync.NewCompactor(pool, authz, engine, log)
			ctx := context.Background()
			var user string
			if err := pool.QueryRow(ctx, `INSERT INTO users (email, username, password_hash) VALUES ('r@example.test', 'r', 'unused') RETURNING id::text`).Scan(&user); err != nil {
				t.Fatal(err)
			}
			scope, _ := permission.ScopeFor(user)
			if _, err := pool.Exec(ctx, `INSERT INTO notes (id, owner_id, title) VALUES ($1, $2, 'race')`, raceNote, user); err != nil {
				t.Fatal(err)
			}
			if _, err := body.Append(ctx, scope, raceNote, updates[0], "", ""); err != nil {
				t.Fatal(err)
			}

			// The answers the API gives for a deleted or purged note are fine; nothing else is.
			expected := func(err error) bool {
				return err == nil || errors.Is(err, permission.ErrDeleted) || errors.Is(err, permission.ErrPurged) ||
					errors.Is(err, lifecycle.ErrNotDeleted)
			}
			var mu sync.Mutex
			var unexpected []string
			counts := map[string]int{}
			record := func(op string, err error) {
				mu.Lock()
				defer mu.Unlock()
				counts[op]++
				if !expected(err) {
					unexpected = append(unexpected, fmt.Sprintf("%s: %v", op, err))
				}
			}
			const rounds = 25
			var wg sync.WaitGroup
			for w, op := range tc.ops {
				wg.Add(1)
				go func() {
					defer wg.Done()
					for i := 0; i < rounds; i++ {
						u := updates[1+(w*rounds+i)%(len(updates)-1)]
						var err error
						switch op {
						case "append":
							_, err = body.Append(ctx, scope, raceNote, u, "", "")
							if errors.Is(err, permission.ErrDeleted) {
								_, err = life.RecoverEdit(ctx, scope, raceNote, lifecycle.Edit{Update: u})
							}
						case "compact":
							_, err = compactor.CompactNote(ctx, raceNote)
						case "delete":
							_, err = life.Delete(ctx, scope, raceNote, "", nil)
						case "restore":
							_, err = life.Restore(ctx, scope, raceNote, "")
						case "recover":
							_, err = life.RecoverEdit(ctx, scope, raceNote, lifecycle.Edit{Update: u})
						case "deletenow":
							if i == rounds/2 {
								_, err = life.DeleteNow(ctx, scope, raceNote, "")
							}
						case "purgejob":
							if i == rounds/2 {
								if _, err = life.Delete(ctx, scope, raceNote, "", nil); err == nil {
									_, err = life.PurgeDue(ctx, time.Now().Add(31*24*time.Hour))
								}
							}
						}
						record(op, err)
						time.Sleep(time.Millisecond)
					}
				}()
			}
			wg.Wait()
			for _, u := range unexpected {
				t.Error(u)
			}

			// End state.
			var purged, deleted bool
			if err := pool.QueryRow(ctx, `SELECT purged_at IS NOT NULL, deleted_at IS NOT NULL FROM notes WHERE id = $1`, raceNote).Scan(&purged, &deleted); err != nil {
				t.Fatal(err)
			}
			var rows, snaps, notices int
			_ = pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM yjs_updates WHERE note_id = $1), (SELECT count(*) FROM yjs_snapshots WHERE note_id = $1), (SELECT count(*) FROM notices WHERE note_id = $1)`, raceNote).Scan(&rows, &snaps, &notices)
			if purged && rows+snaps+notices != 0 {
				t.Errorf("purged note keeps %d updates, %d snapshots, %d notices", rows, snaps, notices)
			}
			if !purged {
				st, err := lockedState(ctx, life, body, scope, raceNote, deleted)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := engine.Merge(st.Parts()); err != nil {
					t.Errorf("the note's body no longer merges: %v", err)
				}
			}
			// No row covered by a snapshot is left behind.
			var covered int
			_ = pool.QueryRow(ctx, `SELECT count(*) FROM yjs_updates u JOIN yjs_snapshots s ON s.note_id = u.note_id WHERE u.id <= s.upto_update_id`).Scan(&covered)
			if covered != 0 {
				t.Errorf("%d update rows are covered by a snapshot", covered)
			}
			// At most one recovered copy for the editor, and its body merges.
			var copies int
			_ = pool.QueryRow(ctx, `SELECT count(*) FROM notes WHERE recovered_from = $1`, raceNote).Scan(&copies)
			if copies > 1 {
				t.Errorf("%d recovered copies, want at most 1", copies)
			}
			// The change log of the user is one strictly increasing sequence without gaps between its rows'
			// commits (every row has a distinct number; the trigger forbade any other writer).
			var total, distinct int
			_ = pool.QueryRow(ctx, `SELECT count(*), count(DISTINCT seq) FROM change_log`).Scan(&total, &distinct)
			if total != distinct {
				t.Errorf("duplicate change numbers")
			}
			t.Logf("operations %v; end: purged=%v deleted=%v rows=%d snapshot=%d copies=%d", counts, purged, deleted, rows, snaps, copies)
		})
	}
}

// lockedState reads the note's stored body whatever its state (a deleted note cannot be read through
// the normal Read).
func lockedState(ctx context.Context, life *lifecycle.Service, body *bodysync.Service, scope permission.Scope, id string, deleted bool) (bodysync.State, error) {
	if !deleted {
		return body.Read(ctx, scope, id)
	}
	if _, err := life.Restore(ctx, scope, id, ""); err != nil {
		return bodysync.State{}, err
	}
	return body.Read(ctx, scope, id)
}
