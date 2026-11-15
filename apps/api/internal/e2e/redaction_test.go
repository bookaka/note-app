//go:build integration

package e2e_test

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"log/slog"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"golang.org/x/crypto/bcrypt"

	"note/api/internal/apitest"
	"note/api/internal/audit"
	"note/api/internal/auth"
	"note/api/internal/bodysync"
	"note/api/internal/folders"
	"note/api/internal/httpapi"
	"note/api/internal/lifecycle"
	"note/api/internal/live"
	"note/api/internal/logx"
	"note/api/internal/notes"
	"note/api/internal/notices"
	"note/api/internal/permission"
	"note/api/internal/testdb"
	"note/api/internal/yjs"
	"note/api/internal/yjs/yjstest"
)

type lockedBuffer struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// AR9.AC1, final check: one scripted session through every part of the server (sign-in, notes,
// body, live socket, delete, restore, recovered copy, notices, delete now, sign-out), logged at
// debug level together with the audit lines, leaves no token, password, note text or query string
// in the output.
func TestAFullSessionLeavesNoSecretsInTheLogs(t *testing.T) {
	pool := testdb.New(t)
	out := &lockedBuffer{}
	log := logx.New(out, slog.LevelDebug)
	authz := permission.New()
	sessions, key := newSessions(t, pool)
	tokens, alive := accessFor(t, key, sessions)
	accounts := auth.NewPGAccounts(pool)
	boss, err := auth.NewBossHandler(accounts, sessions, 4)
	if err != nil {
		t.Fatal(err)
	}
	body := bodysync.New(pool, authz, yjs.New())
	hub := live.New(live.Config{}, tokens, alive, body, log)
	hub.AddRevokeObserver(alive)
	life := lifecycle.New(pool, authz, body, audit.New(out), log)
	life.SetNotifier(hub)
	hub.SetRecoverer(life.RecoverUpdate)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := hub.Listen(ctx, pool); err != nil {
		t.Fatal(err)
	}
	router := httpapi.NewRouter(httpapi.Deps{
		DB: pool, Tokens: tokens, Sessions: alive, Logger: log, ServerVersion: "test",
		Auth:  &httpapi.AuthDeps{Accounts: accounts, Store: sessions, Throttle: auth.NewThrottle(time.Now), Boss: boss},
		Notes: notes.New(pool, authz), Body: body, Live: hub, Lifecycle: life, Notices: notices.New(pool),
		Folders: folders.New(pool, authz),
	})
	srv := httptest.NewServer(router.Handler())
	defer srv.Close()
	defer hub.Shutdown()

	const password = "a long pass phrase that must never appear"
	hash, _ := bcrypt.GenerateFromPassword([]byte(password), 4)
	if _, err := pool.Exec(ctx, `INSERT INTO users (email, username, password_hash) VALUES ('owner@example.test', 'owner', $1)`, string(hash)); err != nil {
		t.Fatal(err)
	}
	c := apitest.New(t, router.Handler())
	c.RemoteAddr = "198.51.100.7:4000"
	resp := c.Do("POST", "/v1/auth/login", map[string]string{"email": "owner@example.test", "password": password})
	var first tokenPair
	resp.JSON(t, &first)
	if first.AccessToken == "" || first.RefreshToken == "" {
		t.Fatalf("login: %d", resp.Status)
	}
	// A wrong password and a username too (their text must not be logged either).
	c.Do("POST", "/v1/auth/login", map[string]string{"email": "owner@example.test", "password": "Wrong-guess-also-secret"})
	c.Do("POST", "/v1/auth/login", map[string]string{"email": "owner", "password": password})
	// Refresh: a rotation, a retry within the grace, and refused tokens.
	var login tokenPair
	c.Do("POST", "/v1/auth/refresh", map[string]string{"refresh_token": first.RefreshToken}).JSON(t, &login)
	c.Do("POST", "/v1/auth/refresh", map[string]string{"refresh_token": first.RefreshToken})
	c.DoUnchecked("POST", "/v1/auth/refresh", map[string]string{"refresh_token": "nr_ForgedRefreshTokenThatMustNotBeLogged0000"})
	c.DoUnchecked("POST", "/v1/auth/refresh", map[string]string{"refresh_token": first.AccessToken})
	c.Headers["Authorization"] = "Bearer " + login.AccessToken
	c.DoUnchecked("GET", "/v1/me", nil, "Authorization", "Bearer "+first.AccessToken+"tampered")

	const noteA = "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1"
	const noteB = "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2"
	secrets := []string{password, "Wrong-guess-also-secret", "ForgedRefreshTokenThatMustNotBeLogged",
		"Salary review notes", "Confidential-folder", "private-tag", "Renamed secret title", "Renamed-secret-folder"}
	secrets = append(secrets, tokenParts(first, login)...)
	const folderA = "c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3"
	c.Do("POST", "/v1/folders", map[string]any{"id": folderA, "name": "Confidential-folder"}, "Idempotency-Key", "secret-folder-key")
	c.Do("PATCH", "/v1/folders/"+folderA, map[string]any{"base_version": 1, "name": "Renamed-secret-folder"})
	c.Do("GET", "/v1/folders", nil)
	c.Do("POST", "/v1/notes", map[string]any{"id": noteA, "title": "Salary review notes", "folder_id": folderA, "tags": []string{"private-tag"}}, "Idempotency-Key", "secret-key-1")
	c.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "title": "Renamed secret title"})
	update := yjstest.Updates(t, "formatted-sample")[0]
	encoded := base64.StdEncoding.EncodeToString(update)
	secrets = append(secrets, encoded[:40], "Tiếng Việt")
	c.Do("POST", "/v1/notes/"+noteA+"/updates", map[string]any{"update": encoded, "ref": "ref-secret"})
	c.Do("GET", "/v1/notes/"+noteA+"/doc", nil)
	page := c.Do("GET", "/v1/notes?limit=1", nil)
	var list struct {
		NextAfter *string `json:"next_after"`
	}
	page.JSON(t, &list)
	c.Do("GET", "/v1/changes?cursor=0&limit=7", nil)

	// The live socket: auth frame with the token, open, update, ping.
	ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/v1/live", nil)
	if err != nil {
		t.Fatal(err)
	}
	send := func(v any) {
		raw, _ := json.Marshal(v)
		_ = ws.Write(ctx, websocket.MessageText, raw)
	}
	read := func() {
		rctx, rcancel := context.WithTimeout(ctx, 5*time.Second)
		defer rcancel()
		_, _, _ = ws.Read(rctx)
	}
	send(map[string]string{"t": "auth", "token": login.AccessToken})
	send(map[string]string{"t": "open", "note": noteA})
	read()
	send(map[string]string{"t": "update", "note": noteA, "data": encoded, "ref": "socket-ref"})
	read()
	send(map[string]string{"t": "ping"})
	read()

	// Delete (the socket is told), an edit to the deleted note (recovered copy and notice), notices,
	// restore, delete now, and another note purged by the job.
	c.Do("DELETE", "/v1/notes/"+noteA, nil)
	read()
	c.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "title": "Renamed secret title"})
	c.Do("GET", "/v1/notices?unread=true", nil)
	c.Do("POST", "/v1/notes/"+noteA+"/restore", nil)
	c.Do("DELETE", "/v1/notes/"+noteA+"/permanent", nil)
	c.Do("POST", "/v1/notes", map[string]any{"id": noteB, "title": "Salary review notes"})
	c.Do("DELETE", "/v1/notes/"+noteB, nil)
	if _, err := life.PurgeDue(ctx, time.Now().Add(31*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	c.Do("POST", "/v1/auth/logout", nil)
	// The server closes the socket with 4002; wait for that and for its log lines (the socket's
	// request line is written when its handler returns).
	for {
		rctx, rcancel := context.WithTimeout(ctx, 5*time.Second)
		_, _, err := ws.Read(rctx)
		rcancel()
		if err != nil {
			if code := websocket.CloseStatus(err); code != live.CodeSessionEnded {
				t.Fatalf("after logout the socket closed with %d, want 4002", code)
			}
			break
		}
	}
	deadline := time.Now().Add(5 * time.Second)
	for !strings.Contains(out.String(), `"route":"/v1/live"`) && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}

	logs := out.String()
	if !strings.Contains(logs, `"event":"audit"`) || !strings.Contains(logs, `"close_code":4002`) || strings.Count(logs, "\n") < 20 {
		t.Fatalf("the log is too thin to prove anything:\n%s", logs)
	}
	assertNoTokenShapes(t, logs)
	for _, s := range secrets {
		if strings.Contains(logs, s) {
			t.Errorf("the logs contain %q", s)
		}
	}
	for _, s := range []string{"limit=1", "cursor=0", "unread=true", "secret-key-1", "ref-secret", "socket-ref"} {
		if strings.Contains(logs, s) {
			t.Errorf("the logs contain the request detail %q", s)
		}
	}
	if list.NextAfter != nil && strings.Contains(logs, *list.NextAfter) {
		t.Error("the logs contain a list cursor")
	}
	t.Logf("%d log lines checked", strings.Count(logs, "\n"))
	if testing.Verbose() {
		t.Log("\n" + logs)
	}
}

type tokenPair struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
}

// tokenParts lists every token of the pairs and the pieces that would identify one in a log: a
// JWT's payload and signature, and a refresh token without its prefix.
func tokenParts(pairs ...tokenPair) []string {
	var out []string
	for _, p := range pairs {
		out = append(out, p.AccessToken, p.RefreshToken, strings.TrimPrefix(p.RefreshToken, "nr_"))
		if parts := strings.Split(p.AccessToken, "."); len(parts) == 3 {
			out = append(out, parts[1], parts[2])
		}
	}
	return out
}

var (
	refreshShape = regexp.MustCompile(`nr_[A-Za-z0-9_-]{16,}`)
	opaqueShape  = regexp.MustCompile(`ns_[A-Za-z0-9_-]{16,}`)
	jwtShape     = regexp.MustCompile(`eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*`)
)

// assertNoTokenShapes fails when anything shaped like a refresh token, an old session token or a
// JWT appears in the logs, whether or not the test knows that token.
func assertNoTokenShapes(t *testing.T, logs string) {
	t.Helper()
	for name, shape := range map[string]*regexp.Regexp{"refresh token": refreshShape, "opaque token": opaqueShape, "JWT": jwtShape} {
		if m := shape.FindString(logs); m != "" {
			t.Errorf("the logs contain a %s: %.12s...", name, m)
		}
	}
}

// Every sign-in path (login, refresh with rotation, grace replay, reuse of a retired token,
// refused tokens, sign-out and sign-out everywhere), logged at debug level, leaves no access
// token, refresh token or password in the output.
func TestNoTokenInLogs(t *testing.T) {
	pool := testdb.New(t)
	out := &lockedBuffer{}
	log := logx.New(out, slog.LevelDebug)
	offset := &atomic.Int64{}
	now := func() time.Time { return time.Now().Add(time.Duration(offset.Load())) }
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	sessions, err := auth.NewPGSessions(pool, key, now)
	if err != nil {
		t.Fatal(err)
	}
	tokens, err := auth.NewTokens(key, now)
	if err != nil {
		t.Fatal(err)
	}
	alive := auth.NewAliveCache(sessions, auth.AliveCacheTTL)
	accounts := auth.NewPGAccounts(pool)
	boss, err := auth.NewBossHandler(accounts, sessions, 4)
	if err != nil {
		t.Fatal(err)
	}
	hub := live.New(live.Config{}, tokens, alive, bodysync.New(pool, permission.New(), yjs.New()), log)
	hub.AddRevokeObserver(alive)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	defer hub.Shutdown()
	if err := hub.Listen(ctx, pool); err != nil {
		t.Fatal(err)
	}
	router := httpapi.NewRouter(httpapi.Deps{
		DB: pool, Tokens: tokens, Sessions: alive, Logger: log, ServerVersion: "test",
		Auth: &httpapi.AuthDeps{Accounts: accounts, Store: sessions, Throttle: auth.NewThrottle(time.Now), Boss: boss},
	})
	const password = "another pass phrase that must never appear"
	hash, _ := bcrypt.GenerateFromPassword([]byte(password), 4)
	if _, err := pool.Exec(ctx, `INSERT INTO users (email, username, password_hash) VALUES ('owner@example.test', 'owner', $1)`, string(hash)); err != nil {
		t.Fatal(err)
	}
	c := apitest.New(t, router.Handler())
	c.RemoteAddr = "198.51.100.8:4000"
	signIn := func() tokenPair {
		var p tokenPair
		c.Do("POST", "/v1/auth/login", map[string]string{"email": "owner@example.test", "password": password}).JSON(t, &p)
		if p.AccessToken == "" {
			t.Fatal("no access token")
		}
		return p
	}
	refresh := func(token string) (tokenPair, int) {
		var p tokenPair
		r := c.DoUnchecked("POST", "/v1/auth/refresh", map[string]string{"refresh_token": token})
		if r.Status == 200 {
			r.JSON(t, &p)
		}
		return p, r.Status
	}
	bearer := func(p tokenPair) []string { return []string{"Authorization", "Bearer " + p.AccessToken} }

	a := signIn()
	c.DoUnchecked("POST", "/v1/auth/login", map[string]string{"email": "owner", "password": password})
	c.DoUnchecked("POST", "/v1/auth/login", map[string]string{"email": "owner@example.test", "password": "Wrong-and-secret-too"})
	a1, _ := refresh(a.RefreshToken)
	a1b, _ := refresh(a.RefreshToken) // within the grace
	c.Do("GET", "/v1/me", nil, bearer(a1)...)
	offset.Add(int64(31 * time.Second))
	if _, status := refresh(a.RefreshToken); status != 401 { // reuse after the grace ends the session
		t.Fatalf("reuse after the grace: %d", status)
	}
	c.DoUnchecked("GET", "/v1/me", nil, bearer(a1)...)
	refresh("nr_" + strings.Repeat("Z", 43))
	refresh("ns_" + strings.Repeat("Y", 43))
	b := signIn()
	c.DoUnchecked("GET", "/v1/me", nil, "Authorization", "Bearer "+b.AccessToken+"x")
	c.DoUnchecked("GET", "/v1/me", nil, "Authorization", "Bearer ns_"+strings.Repeat("W", 43))
	c.Do("POST", "/v1/auth/logout", nil, bearer(b)...)
	d := signIn()
	c.Do("POST", "/v1/auth/logout-all", nil, bearer(d)...)
	refresh(d.RefreshToken)

	logs := out.String()
	if strings.Count(logs, `"msg":"request"`) < 15 || !strings.Contains(logs, `"route":"/v1/auth/refresh"`) {
		t.Fatalf("the log is too thin to prove anything:\n%s", logs)
	}
	for _, s := range append(tokenParts(a, a1, a1b, b, d), password, "Wrong-and-secret-too", strings.Repeat("Z", 43), strings.Repeat("W", 43)) {
		if s != "" && strings.Contains(logs, s) {
			t.Errorf("the logs contain %.16q...", s)
		}
	}
	assertNoTokenShapes(t, logs)
}
