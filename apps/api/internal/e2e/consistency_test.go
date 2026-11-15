//go:build integration

package e2e_test

import (
	"bytes"
	"context"
	cryptorand "crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/auth"
	"note/api/internal/bodysync"
	"note/api/internal/db"
	"note/api/internal/httpapi"
	"note/api/internal/lifecycle"
	"note/api/internal/live"
	"note/api/internal/logx"
	"note/api/internal/notes"
	"note/api/internal/permission"
	"note/api/internal/serve"
	"note/api/internal/testdb"
	"note/api/internal/yjs"
	"note/api/internal/yjs/yjstest"
)

// fingerprint is every row that a note write can touch, in a stable order.
func fingerprint(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	queries := []string{
		`SELECT coalesce(string_agg(concat_ws('|', id, owner_id, title, folder, array_to_string(tags, ','), version,
		   deleted_at IS NOT NULL, purge_after IS NOT NULL, purged_at IS NOT NULL, recovered_from, compaction_blocked_at IS NOT NULL), ';' ORDER BY id), '') FROM notes`,
		`SELECT coalesce(string_agg(concat_ws('|', id, note_id, md5(data), client_ref), ';' ORDER BY id), '') FROM yjs_updates`,
		`SELECT coalesce(string_agg(concat_ws('|', note_id, md5(data), upto_update_id), ';' ORDER BY note_id), '') FROM yjs_snapshots`,
		`SELECT coalesce(string_agg(concat_ws('|', seq, audience_user_id, note_id, kind, note_version), ';' ORDER BY seq), '') FROM change_log`,
		`SELECT value::text FROM change_counter`,
		`SELECT coalesce(string_agg(concat_ws('|', user_id, kind, note_id, payload::text, read_at IS NOT NULL), ';' ORDER BY id), '') FROM notices`,
		`SELECT coalesce(string_agg(concat_ws('|', user_id, key, status, note_id), ';' ORDER BY key), '') FROM idempotency_keys`,
	}
	var b strings.Builder
	for _, q := range queries {
		var s string
		if err := pool.QueryRow(context.Background(), q).Scan(&s); err != nil {
			t.Fatal(err)
		}
		b.WriteString(s)
		b.WriteString("\n")
	}
	return b.String()
}

// AR9.AC3, primary test: a failure between any two statements of each multi-row write leaves no
// trace; once the write gets through, all of it is there.
func TestEveryMultiRowWriteIsAllOrNothing(t *testing.T) {
	pool := testdb.New(t)
	log := logx.New(io.Discard, slog.LevelError)
	authz := permission.New()
	engine := yjs.New()
	body := bodysync.New(pool, authz, engine)
	life := lifecycle.New(pool, authz, body, nil, log)
	compactor := bodysync.NewCompactor(pool, authz, engine, log)
	noteSvc := notes.New(pool, authz)
	ctx := context.Background()
	var user string
	if err := pool.QueryRow(ctx, `INSERT INTO users (email, username, password_hash) VALUES ('c@example.test', 'c', 'unused') RETURNING id::text`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	scope, _ := permission.ScopeFor(user)
	const x = "abababab-abab-4bab-8bab-abababababab"
	const y = "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd"
	updates := yjstest.Updates(t, "typing-history")
	title := "t"

	steps := []struct {
		name string
		op   func(ctx context.Context) error
	}{
		{"create", func(ctx context.Context) error {
			_, err := noteSvc.Create(ctx, scope, "k-create", notes.CreateInput{ID: x, Title: &title})
			return err
		}},
		{"patch", func(ctx context.Context) error {
			nt := "renamed"
			_, err := noteSvc.Patch(ctx, scope, x, "k-patch", notes.PatchInput{BaseVersion: 1, Title: &nt})
			return err
		}},
		{"append", func(ctx context.Context) error {
			_, err := body.Append(ctx, scope, x, updates[0], "r", "")
			return err
		}},
		{"more appends (no faults)", nil},
		{"compaction", func(ctx context.Context) error {
			res, err := compactor.CompactNote(ctx, x)
			if err == nil && res.Merged == 0 {
				return errors.New("nothing compacted")
			}
			return err
		}},
		{"soft delete", func(ctx context.Context) error {
			_, err := life.Delete(ctx, scope, x, "k-del", nil)
			return err
		}},
		{"recovered copy", func(ctx context.Context) error {
			_, err := life.RecoverEdit(ctx, scope, x, lifecycle.Edit{Update: updates[20]})
			return err
		}},
		{"restore", func(ctx context.Context) error {
			_, err := life.Restore(ctx, scope, x, "k-restore")
			return err
		}},
		{"delete now", func(ctx context.Context) error {
			_, err := life.DeleteNow(ctx, scope, x, "k-purge")
			return err
		}},
		{"set up the purge job", nil},
		{"purge job", func(ctx context.Context) error {
			n, err := life.PurgeDue(ctx, time.Now().Add(31*24*time.Hour))
			if err == nil && n == 0 {
				return db.ErrInjected // the job logs a failed note and carries on; nothing was purged
			}
			return err
		}},
	}
	for _, step := range steps {
		switch step.name {
		case "more appends (no faults)":
			for _, u := range updates[1:10] {
				if _, err := body.Append(ctx, scope, x, u, "", ""); err != nil {
					t.Fatal(err)
				}
			}
			continue
		case "set up the purge job":
			if _, err := noteSvc.Create(ctx, scope, "", notes.CreateInput{ID: y}); err != nil {
				t.Fatal(err)
			}
			if _, err := body.Append(ctx, scope, y, updates[0], "", ""); err != nil {
				t.Fatal(err)
			}
			if _, err := life.Delete(ctx, scope, y, "", nil); err != nil {
				t.Fatal(err)
			}
			continue
		}
		faults := 0
		for n := 1; ; n++ {
			if n > 100 {
				t.Fatalf("%s: still failing after 100 statements", step.name)
			}
			before := fingerprint(t, pool)
			err := step.op(db.FailStatement(ctx, n))
			after := fingerprint(t, pool)
			if errors.Is(err, db.ErrInjected) {
				faults++
				if after != before {
					t.Fatalf("%s: a failure at statement %d left a partial write", step.name, n)
				}
				continue
			}
			if err != nil {
				t.Fatalf("%s: %v", step.name, err)
			}
			if after == before {
				t.Fatalf("%s: succeeded but changed nothing", step.name)
			}
			break
		}
		t.Logf("%s: a failure at each of its %d statements rolled back fully", step.name, faults)
		if faults < 2 {
			t.Errorf("%s: only %d statements: not a multi-row write?", step.name, faults)
		}
	}
	var purged int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM notes WHERE purged_at IS NOT NULL`).Scan(&purged)
	if purged != 2 {
		t.Fatalf("%d purged notes at the end, want 2", purged)
	}
}

// Graceful shutdown: sockets get 1001 at once, new connections are refused, and a request in
// flight finishes before the server is gone.
func TestGracefulShutdownClosesSocketsAndFinishesInFlightRequests(t *testing.T) {
	s := newStack(t) // only its database and user are used here
	ctx := context.Background()
	log := logx.New(io.Discard, slog.LevelError)
	authz := permission.New()
	body := bodysync.New(s.pool, authz, yjs.New())
	hub := live.New(live.Config{}, s.tokens, s.alive, body, log)
	hub.AddRevokeObserver(s.alive)
	router := httpapi.NewRouter(httpapi.Deps{
		DB: s.pool, Tokens: s.tokens, Sessions: s.alive, Logger: log, ServerVersion: "test",
		Notes: notes.New(s.pool, authz), Body: body, Live: hub,
	})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: router.Handler(), ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = srv.Serve(ln) }()
	base := "http://" + ln.Addr().String()
	pair, _ := s.sessions.Create(ctx, s.userID, "t")
	tok := pair.AccessToken

	// A socket that follows the note.
	ws, _, err := websocket.Dial(ctx, "ws://"+ln.Addr().String()+"/v1/live", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	_ = ws.Write(ctx, websocket.MessageText, []byte(`{"t":"auth","token":"`+tok+`"}`))
	_ = ws.Write(ctx, websocket.MessageText, []byte(`{"t":"open","note":"`+sharedNote+`"}`))
	if _, _, err := ws.Read(ctx); err != nil {
		t.Fatal(err)
	}

	// Hold the note's lock so an append waits in the middle of its transaction.
	holder, err := s.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := holder.Exec(ctx, `SELECT pg_advisory_xact_lock(7270, hashtext($1))`, sharedNote); err != nil {
		t.Fatal(err)
	}
	result := make(chan int, 1)
	go func() {
		raw, _ := json.Marshal(map[string]string{"update": base64.StdEncoding.EncodeToString(yjstest.Updates(t, "formatted-sample")[0])})
		req, _ := http.NewRequest("POST", base+"/v1/notes/"+sharedNote+"/updates", bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			result <- -1
			return
		}
		resp.Body.Close()
		result <- resp.StatusCode
	}()
	time.Sleep(300 * time.Millisecond) // the request is now waiting for the lock

	done := make(chan error, 1)
	start := time.Now()
	go func() { done <- serve.Graceful(srv, hub.Shutdown, serve.ShutdownTimeout) }()

	// The socket is closed at once with 1001.
	readCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	_, _, err = ws.Read(readCtx)
	cancel()
	if code := websocket.CloseStatus(err); code != websocket.StatusGoingAway {
		t.Errorf("socket closed with %d, want 1001", code)
	}
	if d := time.Since(start); d > time.Second {
		t.Errorf("the socket took %v to close", d)
	}
	// New connections are refused.
	time.Sleep(100 * time.Millisecond)
	if resp, err := http.Get(base + "/health"); err == nil {
		resp.Body.Close()
		t.Error("a new request was accepted during shutdown")
	}
	// The request in flight finishes once the lock is free, before Shutdown returns.
	select {
	case <-done:
		t.Fatal("shutdown returned while a request was still in flight")
	default:
	}
	_ = holder.Commit(ctx)
	if code := <-result; code != 200 {
		t.Errorf("the in-flight request ended with %d, want 200", code)
	}
	if err := <-done; err != nil {
		t.Errorf("shutdown: %v", err)
	}
	var n int
	_ = s.pool.QueryRow(ctx, `SELECT count(*) FROM yjs_updates WHERE note_id = $1`, sharedNote).Scan(&n)
	if n != 1 {
		t.Errorf("%d updates stored, want 1", n)
	}
}

// One scripted kill: the real server binary runs against a test database, a write loop runs from
// several clients, the process is killed without warning, and the database is checked.
func TestKillingTheServerDuringWritesLeavesTheDatabaseConsistent(t *testing.T) {
	if testing.Short() {
		t.Skip("builds and runs the server binary")
	}
	pool := testdb.New(t)
	ctx := context.Background()
	bin := filepath.Join(t.TempDir(), "api.exe")
	build := exec.Command("go", "build", "-o", bin, "./cmd/api")
	build.Dir = filepath.Join("..", "..")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	var user string
	if err := pool.QueryRow(ctx, `INSERT INTO users (email, username, password_hash) VALUES ('k@example.test', 'k', 'unused') RETURNING id::text`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	sessions, key := newSessions(t, pool)
	pair, err := sessions.Create(ctx, user, "kill")
	if err != nil {
		t.Fatal(err)
	}
	tok := pair.AccessToken
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr := ln.Addr().String()
	ln.Close()
	cmd := exec.Command(bin)
	cmd.Env = append(os.Environ(), "DATABASE_URL="+pool.Config().ConnString(), "API_ADDR="+addr, "LOG_LEVEL=error",
		"JWT_SIGNING_KEY="+base64.StdEncoding.EncodeToString(key))
	cmd.Stdout, cmd.Stderr = io.Discard, io.Discard
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill() }()
	base := "http://" + addr
	deadline := time.Now().Add(20 * time.Second)
	for {
		resp, err := http.Get(base + "/health")
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == 200 {
				break
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("the server did not start")
		}
		time.Sleep(100 * time.Millisecond)
	}

	updates := yjstest.Updates(t, "typing-history")
	client := &http.Client{Timeout: 5 * time.Second}
	call := func(method, path string, body any, key string) int {
		var r io.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			r = bytes.NewReader(raw)
		}
		req, _ := http.NewRequest(method, base+path, r)
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Content-Type", "application/json")
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		resp, err := client.Do(req)
		if err != nil {
			return -1
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	var ok atomic.Int64
	var wg sync.WaitGroup
	stop := make(chan struct{})
	for w := 0; w < 4; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; ; i++ {
				select {
				case <-stop:
					return
				default:
				}
				id := fmt.Sprintf("%08x-0000-4000-8000-%012x", w+1, i)
				if call("POST", "/v1/notes", map[string]any{"id": id, "title": "n"}, "c-"+id) != 201 {
					return // the server is gone
				}
				for j := 0; j < 3; j++ {
					if call("POST", "/v1/notes/"+id+"/updates", map[string]string{"update": base64.StdEncoding.EncodeToString(updates[j])}, "") == 200 {
						ok.Add(1)
					}
				}
				call("PATCH", "/v1/notes/"+id, map[string]any{"base_version": 1, "title": "m"}, "p-"+id)
				if i%3 == 0 {
					call("DELETE", "/v1/notes/"+id, nil, "d-"+id)
				}
			}
		}()
	}
	time.Sleep(1500 * time.Millisecond)
	if err := cmd.Process.Kill(); err != nil { // no warning, no shutdown
		t.Fatal(err)
	}
	close(stop)
	wg.Wait()
	_ = cmd.Wait()
	if ok.Load() == 0 {
		t.Fatal("no write got through before the kill; the test proved nothing")
	}
	time.Sleep(500 * time.Millisecond) // Postgres notices the dropped connections and rolls back

	check := func(name, q string) {
		t.Helper()
		var bad int
		if err := pool.QueryRow(ctx, q).Scan(&bad); err != nil {
			t.Fatal(err)
		}
		if bad != 0 {
			t.Errorf("%s: %d", name, bad)
		}
	}
	// Every note's newest change row carries its current version, and the log has one row per version step.
	check("notes whose last change row does not match their version",
		`SELECT count(*) FROM notes n WHERE n.version <> (SELECT max(note_version) FROM change_log c WHERE c.note_id = n.id)`)
	check("notes with a version that has no change row",
		`SELECT count(*) FROM notes n WHERE (SELECT count(*) FROM change_log c WHERE c.note_id = n.id) <> n.version`)
	check("change rows for notes that do not exist", `SELECT count(*) FROM change_log c WHERE NOT EXISTS (SELECT 1 FROM notes n WHERE n.id = c.note_id)`)
	check("change numbers out of step with the counter", `SELECT count(*) FROM change_counter WHERE value <> (SELECT coalesce(max(seq), 0) FROM change_log)`)
	check("half-done idempotency keys", `SELECT count(*) FROM idempotency_keys WHERE status = 0 OR response IS NULL`)
	check("deleted notes without a tombstone row",
		`SELECT count(*) FROM notes n WHERE n.deleted_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM change_log c WHERE c.note_id = n.id AND c.kind = 'tombstone')`)
	check("update rows whose note version does not count them",
		`SELECT count(*) FROM notes n WHERE (SELECT count(*) FROM yjs_updates u WHERE u.note_id = n.id) > n.version`)
	var notesN, rows int
	_ = pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM notes), (SELECT count(*) FROM yjs_updates)`).Scan(&notesN, &rows)
	t.Logf("killed after %d stored updates; the database holds %d notes and %d update rows, consistent", ok.Load(), notesN, rows)
}

// newSessions builds the session store with a random signing key and returns the key too.
func newSessions(t *testing.T, pool *pgxpool.Pool) (*auth.PGSessions, []byte) {
	t.Helper()
	key := make([]byte, 32)
	if _, err := cryptorand.Read(key); err != nil {
		t.Fatal(err)
	}
	sessions, err := auth.NewPGSessions(pool, key, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	return sessions, key
}

// accessFor builds what the HTTP layer checks bearer tokens with: the verifier for the signing key
// and the session cache in front of the store.
func accessFor(t *testing.T, key []byte, sessions *auth.PGSessions) (*auth.Tokens, *auth.AliveCache) {
	t.Helper()
	tokens, err := auth.NewTokens(key, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	return tokens, auth.NewAliveCache(sessions, auth.AliveCacheTTL)
}
