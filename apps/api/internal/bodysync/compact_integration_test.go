//go:build integration

package bodysync_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/bodysync"
	"note/api/internal/logx"
	"note/api/internal/permission"
	"note/api/internal/testdb"
	"note/api/internal/yjs"
	"note/api/internal/yjs/yjstest"
)

type env struct {
	t      *testing.T
	pool   *pgxpool.Pool
	authz  *permission.Authorizer
	body   *bodysync.Service
	user   string
	scope  permission.Scope
	engine yjs.Engine
}

func newEnv(t *testing.T) *env {
	t.Helper()
	pool := testdb.New(t)
	e := &env{t: t, pool: pool, authz: permission.New(), engine: yjs.New()}
	e.body = bodysync.New(pool, e.authz, e.engine)
	if err := pool.QueryRow(context.Background(),
		`INSERT INTO users (email, username, password_hash) VALUES ('me@example.test', 'me', 'unused') RETURNING id::text`).Scan(&e.user); err != nil {
		t.Fatal(err)
	}
	e.scope, _ = permission.ScopeFor(e.user)
	return e
}

func (e *env) compactor(engine yjs.Engine) *bodysync.Compactor {
	return bodysync.NewCompactor(e.pool, e.authz, engine, logx.New(io.Discard, slog.LevelError))
}

func (e *env) note(id string) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO notes (id, owner_id) VALUES ($1, $2)`, id, e.user); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) push(id string, updates ...[]byte) {
	e.t.Helper()
	for _, u := range updates {
		if _, err := e.body.Append(context.Background(), e.scope, id, u, "", ""); err != nil {
			e.t.Fatal(err)
		}
	}
}

func (e *env) text(id string) string {
	e.t.Helper()
	st, err := e.body.Read(context.Background(), e.scope, id)
	if err != nil {
		e.t.Fatal(err)
	}
	merged, err := e.engine.Merge(st.Parts())
	if err != nil {
		e.t.Fatal(err)
	}
	text, err := e.engine.PlainText(merged, "content")
	if err != nil {
		e.t.Fatal(err)
	}
	return strings.ReplaceAll(text, "\n", "")
}

func (e *env) rows(id string) int {
	e.t.Helper()
	var n int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM yjs_updates WHERE note_id = $1`, id).Scan(&n)
	return n
}

const (
	n1 = "11111111-1111-4111-8111-111111111111"
	n2 = "22222222-2222-4222-8222-222222222222"
	n3 = "33333333-3333-4333-8333-333333333333"
)

func TestCrossingAThresholdQueuesTheNoteAndCompactionKeepsTheText(t *testing.T) {
	e := newEnv(t)
	c := e.compactor(e.engine)
	e.body.OnCompactionDue(c.Enqueue)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go c.Run(ctx)

	// 200 updates.
	e.note(n1)
	updates := yjstest.Updates(t, "typing-history")
	e.push(n1, updates[:199]...)
	time.Sleep(100 * time.Millisecond)
	if e.rows(n1) != 199 {
		t.Fatal("compacted before the threshold")
	}
	e.push(n1, updates[199])
	waitFor(t, func() bool { return e.rows(n1) == 0 })
	var upto int64
	var bytes int
	if err := e.pool.QueryRow(ctx, `SELECT upto_update_id, bytes FROM yjs_snapshots WHERE note_id = $1`, n1).Scan(&upto, &bytes); err != nil {
		t.Fatal(err)
	}
	merged, _ := e.engine.Merge(updates[:200])
	wantText, _ := e.engine.PlainText(merged, "content")
	if got := e.text(n1); got != strings.ReplaceAll(wantText, "\n", "") {
		t.Fatalf("text after compaction %q, want %q", got, wantText)
	}
	// Later updates go on top of the snapshot.
	e.push(n1, updates[200:]...)
	if e.rows(n1) != len(updates)-200 {
		t.Fatalf("%d rows after the snapshot, want %d", e.rows(n1), len(updates)-200)
	}
	if got := e.text(n1); got != yjstest.Text(t, "typing-history") {
		t.Fatalf("final text %q", got)
	}

	// 1 MiB of updates: six copies of a 199 KB note.
	e.note(n2)
	big := yjstest.Updates(t, "large-note")[0]
	for i := 0; i < 5; i++ {
		e.push(n2, big)
	}
	time.Sleep(100 * time.Millisecond)
	if e.rows(n2) != 5 {
		t.Fatal("compacted under 1 MiB")
	}
	e.push(n2, big)
	waitFor(t, func() bool { return e.rows(n2) == 0 })
	if got := e.text(n2); got != yjstest.Text(t, "large-note") {
		t.Fatalf("large note text differs after compaction (%d chars)", len(got))
	}
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatal("timed out")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// The compacted snapshot of every fixture, read by JS Yjs with the editor schema, is the fixture's
// original document.
func TestCompactedSnapshotsReadBackInJSAsTheOriginal(t *testing.T) {
	root, _ := filepath.Abs(filepath.Join("..", "..", "..", ".."))
	tsx := filepath.Join(root, "node_modules", "tsx", "dist", "cli.mjs")
	if _, err := os.Stat(tsx); err != nil {
		t.Skip("node_modules/tsx is not installed")
	}
	e := newEnv(t)
	c := e.compactor(e.engine)
	out := t.TempDir()
	names := []string{"formatted-sample", "concurrent-same-paragraph", "deletes-and-image", "large-note",
		"same-position-and-overlapping-delete", "typing-history", "emoji-offsets"}
	for i, name := range names {
		id := fmt.Sprintf("1111111%d-1111-4111-8111-111111111111", i)
		e.note(id)
		updates := yjstest.Updates(t, name)
		// Compact twice on the way, so a snapshot is itself merged into the next one.
		half := len(updates) / 2
		e.push(id, updates[:half]...)
		if _, err := c.CompactNote(context.Background(), id); err != nil && half > 0 {
			t.Fatal(err)
		}
		e.push(id, updates[half:]...)
		if _, err := c.CompactNote(context.Background(), id); err != nil {
			t.Fatal(err)
		}
		var snap []byte
		if err := e.pool.QueryRow(context.Background(), `SELECT data FROM yjs_snapshots WHERE note_id = $1`, id).Scan(&snap); err != nil {
			t.Fatal(err)
		}
		if e.rows(id) != 0 {
			t.Fatalf("%s: rows left after compaction", name)
		}
		s := base64.StdEncoding.EncodeToString(snap)
		raw, _ := json.Marshal(map[string]string{"merged": s, "snapshot": s})
		if err := os.WriteFile(filepath.Join(out, name+".json"), raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	cmd := exec.Command("node", tsx, filepath.Join(root, "apps", "mobile", "src", "yjs-fixtures", "verify-go-output.ts"),
		out, filepath.Join(root, "apps", "api", "internal", "yjs", "testdata"))
	cmd.Dir = filepath.Join(root, "apps", "mobile")
	output, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(output), "ALL OK") {
		t.Fatalf("JS reads the compacted snapshots differently: %v\n%s", err, output)
	}
}

// Compaction racing appends loses nothing: every update ends up in the snapshot or after it.
func TestCompactionRacingAppendsLosesNothing(t *testing.T) {
	e := newEnv(t)
	c := e.compactor(e.engine)
	e.note(n1)
	updates := yjstest.Updates(t, "typing-history")
	var wg sync.WaitGroup
	wg.Add(3)
	go func() {
		defer wg.Done()
		for _, u := range updates {
			if _, err := e.body.Append(context.Background(), e.scope, n1, u, "", ""); err != nil {
				t.Errorf("append: %v", err)
				return
			}
		}
	}()
	var mu sync.Mutex
	compactions := 0
	// Two compactors at once (a startup scan and an append can queue the same note twice in a row).
	for w := 0; w < 2; w++ {
		go func() {
			defer wg.Done()
			for i := 0; i < 40; i++ {
				res, err := c.CompactNote(context.Background(), n1)
				if err != nil {
					t.Errorf("compact: %v", err)
					return
				}
				if res.Merged > 0 {
					mu.Lock()
					compactions++
					mu.Unlock()
				}
				time.Sleep(5 * time.Millisecond)
			}
		}()
	}
	wg.Wait()
	if compactions < 3 {
		t.Logf("only %d compactions overlapped the appends", compactions)
	}
	if got := e.text(n1); got != yjstest.Text(t, "typing-history") {
		t.Fatalf("text after racing compactions %q", got)
	}
	// The snapshot's upto id and the remaining rows fit together: no row at or below it is left.
	var left int
	_ = e.pool.QueryRow(context.Background(),
		`SELECT count(*) FROM yjs_updates u JOIN yjs_snapshots s ON s.note_id = u.note_id WHERE u.id <= s.upto_update_id`).Scan(&left)
	if left != 0 {
		t.Fatalf("%d update rows are covered by the snapshot but still stored", left)
	}
}

type failingMerge struct {
	yjs.Engine
	out []byte
}

func (f failingMerge) Merge([][]byte) ([]byte, error) {
	if f.out != nil {
		return f.out, nil
	}
	return nil, yjs.ErrInvalidUpdate
}

func TestAFailingMergeBlocksCompactionButTheNoteKeepsWorking(t *testing.T) {
	e := newEnv(t)
	updates := yjstest.Updates(t, "concurrent-same-paragraph")
	for name, engine := range map[string]failingMerge{
		"merge error":  {Engine: e.engine},
		"over 16 MiB":  {Engine: e.engine, out: make([]byte, bodysync.MaxDocBytes+1)},
		"empty result": {Engine: e.engine, out: []byte{}},
	} {
		t.Run(name, func(t *testing.T) {
			id := n1
			switch name {
			case "over 16 MiB":
				id = n2
			case "empty result":
				id = n3
			}
			e.note(id)
			e.push(id, updates[:2]...)
			c := e.compactor(engine)
			if _, err := c.CompactNote(context.Background(), id); !errors.Is(err, bodysync.ErrCompactionBlocked) {
				t.Fatalf("got %v, want ErrCompactionBlocked", err)
			}
			var blocked bool
			_ = e.pool.QueryRow(context.Background(), `SELECT compaction_blocked_at IS NOT NULL FROM notes WHERE id = $1`, id).Scan(&blocked)
			if !blocked || e.rows(id) != 2 {
				t.Fatalf("blocked=%v rows=%d", blocked, e.rows(id))
			}
			// The note keeps working: appends and reads.
			e.push(id, updates[2])
			if got := e.text(id); got != yjstest.Text(t, "concurrent-same-paragraph") {
				t.Fatalf("text %q", got)
			}
			// A blocked note is skipped, even by a working engine, until an operator clears it.
			if _, err := e.compactor(e.engine).CompactNote(context.Background(), id); !errors.Is(err, bodysync.ErrCompactionBlocked) {
				t.Fatalf("second try: %v", err)
			}
			if e.rows(id) != 3 {
				t.Fatal("a blocked note was compacted")
			}
		})
	}
}

func TestStartupScanQueuesOnlyNotesOverAThreshold(t *testing.T) {
	e := newEnv(t)
	updates := yjstest.Updates(t, "typing-history")
	e.note(n1) // over: 210 updates
	e.push(n1, updates[:210]...)
	e.note(n2) // under: 10 updates
	e.push(n2, updates[:10]...)
	e.note(n3) // over but blocked
	e.push(n3, updates[:205]...)
	if _, err := e.pool.Exec(context.Background(), `UPDATE notes SET compaction_blocked_at = now() WHERE id = $1`, n3); err != nil {
		t.Fatal(err)
	}
	c := e.compactor(e.engine)
	n, err := c.ScanOnStartup(context.Background())
	if err != nil || n != 1 {
		t.Fatalf("queued %d (err %v), want 1", n, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go c.Run(ctx)
	waitFor(t, func() bool { return e.rows(n1) == 0 })
	if e.rows(n2) != 10 || e.rows(n3) != 205 {
		t.Fatalf("rows n2=%d n3=%d", e.rows(n2), e.rows(n3))
	}
}

func TestPurgedAndMissingNotesAreNotCompacted(t *testing.T) {
	e := newEnv(t)
	c := e.compactor(e.engine)
	if _, err := c.CompactNote(context.Background(), n1); !errors.Is(err, permission.ErrForbiddenOrMissing) {
		t.Fatalf("missing note: %v", err)
	}
	e.note(n2)
	if _, err := e.pool.Exec(context.Background(), `UPDATE notes SET deleted_at = now(), purge_after = now(), purged_at = now() WHERE id = $1`, n2); err != nil {
		t.Fatal(err)
	}
	if _, err := c.CompactNote(context.Background(), n2); !errors.Is(err, permission.ErrPurged) {
		t.Fatalf("purged note: %v", err)
	}
}
