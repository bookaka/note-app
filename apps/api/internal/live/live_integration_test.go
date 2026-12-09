//go:build integration

package live_test

import (
	"context"
	cryptorand "crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"

	"note/api/internal/admin"
	"note/api/internal/audit"
	"note/api/internal/auth"
	"note/api/internal/bodysync"
	"note/api/internal/httpapi"
	"note/api/internal/lifecycle"
	"note/api/internal/live"
	"note/api/internal/logx"
	"note/api/internal/notes"
	"note/api/internal/permission"
	"note/api/internal/shares"
	"note/api/internal/testdb"
	"note/api/internal/yjs"
	"note/api/internal/yjs/yjstest"
)

const (
	noteA    = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	noteB    = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
	missing  = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
	password = "correct horse battery"
)

type env struct {
	t        *testing.T
	pool     *pgxpool.Pool
	sessions *auth.PGSessions
	key      []byte // the JWT signing key
	clock    *testClock
	body     *bodysync.Service
	hub      *live.Hub
	srv      *httptest.Server
	alice    string // user ids
	bob      string
}

// testClock is the server's clock (tokens, sessions, hub) with an adjustable offset from now.
type testClock struct{ offset atomic.Int64 }

func (c *testClock) now() time.Time          { return time.Now().Add(time.Duration(c.offset.Load())) }
func (c *testClock) advance(d time.Duration) { c.offset.Add(int64(d)) }
func (c *testClock) shifted(d time.Duration) func() time.Time {
	return func() time.Time { return c.now().Add(d) }
}

func newEnv(t *testing.T, cfg live.Config, readTimeout time.Duration) *env {
	return newEnvCached(t, cfg, readTimeout, auth.AliveCacheTTL)
}

// newEnvCached wires the server as cmd/api does, with the session cache's time to live set to
// aliveTTL (0: every session check reaches the database).
func newEnvCached(t *testing.T, cfg live.Config, readTimeout, aliveTTL time.Duration) *env {
	t.Helper()
	pool := testdb.New(t)
	clock := &testClock{}
	key := make([]byte, 32)
	if _, err := cryptorand.Read(key); err != nil {
		t.Fatal(err)
	}
	sessions, err := auth.NewPGSessions(pool, key, clock.now)
	if err != nil {
		t.Fatal(err)
	}
	tokens, err := auth.NewTokens(key, clock.now)
	if err != nil {
		t.Fatal(err)
	}
	alive := auth.NewAliveCache(sessions, aliveTTL)
	if cfg.Now == nil {
		cfg.Now = clock.now
	}
	accounts := auth.NewPGAccounts(pool)
	boss, err := auth.NewBossHandler(accounts, sessions, 4)
	if err != nil {
		t.Fatal(err)
	}
	log := logx.New(io.Discard, slog.LevelError)
	authz := permission.New()
	body := bodysync.New(pool, authz, yjs.New())
	hub := live.New(cfg, tokens, alive, body, log)
	hub.AddRevokeObserver(alive)
	hub.SetDirectory(func(ctx context.Context, userID string) (string, error) {
		u, err := accounts.FindByID(ctx, userID)
		if err != nil {
			return "", err
		}
		return u.Email, nil
	})
	hub.SetRecoverer(lifecycle.New(pool, authz, body, nil, log).RecoverUpdate)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	if err := hub.Listen(ctx, pool); err != nil {
		t.Fatal(err)
	}
	router := httpapi.NewRouter(httpapi.Deps{
		DB: pool, Tokens: tokens, Sessions: alive, Logger: log, ServerVersion: "test", MinAppVersion: cfg.MinAppVersion,
		Auth:  &httpapi.AuthDeps{Accounts: accounts, Store: sessions, Throttle: auth.NewThrottle(time.Now), Boss: boss},
		Notes: notes.New(pool, authz), Body: body, Live: hub,
	})
	srv := httptest.NewUnstartedServer(router.Handler())
	srv.Config.ReadTimeout = readTimeout
	srv.Start()
	t.Cleanup(func() {
		hub.Shutdown()
		srv.Close()
	})
	e := &env{t: t, pool: pool, sessions: sessions, key: key, clock: clock, body: body, hub: hub, srv: srv}
	e.alice = e.addUser("alice")
	e.bob = e.addUser("bob")
	return e
}

func (e *env) addUser(name string) string {
	e.t.Helper()
	hash, _ := bcrypt.GenerateFromPassword([]byte(password), 4)
	var id string
	if err := e.pool.QueryRow(context.Background(),
		`INSERT INTO users (email, username, password_hash) VALUES ($1, $2, $3) RETURNING id::text`,
		name+"@example.test", name, string(hash)).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

func (e *env) token(user string) string {
	e.t.Helper()
	return e.pair(user).AccessToken
}

// pair starts a session for the user.
func (e *env) pair(user string) auth.Pair {
	e.t.Helper()
	pair, err := e.sessions.Create(context.Background(), user, "test")
	if err != nil {
		e.t.Fatal(err)
	}
	return pair
}

// signer issues access tokens with the server's key on a clock shifted by skew (or with another
// key, to forge them).
func (e *env) signer(key []byte, skew time.Duration) *auth.Tokens {
	e.t.Helper()
	tokens, err := auth.NewTokens(key, e.clock.shifted(skew))
	if err != nil {
		e.t.Fatal(err)
	}
	return tokens
}

// post sends a signed-in POST to the HTTP API and returns the status.
func (e *env) post(path, token string) int {
	e.t.Helper()
	req, _ := http.NewRequest("POST", e.srv.URL+path, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	resp.Body.Close()
	return resp.StatusCode
}

func (e *env) note(owner, id string) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO notes (id, owner_id) VALUES ($1, $2)`, id, owner); err != nil {
		e.t.Fatal(err)
	}
}

// client is a test socket. One goroutine reads every frame into a channel: a read with a timeout
// cannot be used directly, because the library closes the connection when a read's context ends.
type client struct {
	t      *testing.T
	ws     *websocket.Conn
	frames chan []byte
	err    error // set before frames is closed
}

func (c *client) pump() {
	for {
		_, raw, err := c.ws.Read(context.Background())
		if err != nil {
			c.err = err
			close(c.frames)
			return
		}
		c.frames <- raw
	}
}

func (e *env) dial(query string) *client {
	e.t.Helper()
	url := "ws" + strings.TrimPrefix(e.srv.URL, "http") + "/v1/live" + query
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		e.t.Fatal(err)
	}
	ws.SetReadLimit(64 << 20)
	c := &client{t: e.t, ws: ws, frames: make(chan []byte, 1024)}
	go c.pump()
	e.t.Cleanup(func() { _ = ws.CloseNow() })
	return c
}

// authed dials and signs in.
func (e *env) authed(token string) *client {
	c := e.dial("")
	c.send(map[string]any{"t": "auth", "token": token, "client_version": "1.0.0"})
	return c
}

func (c *client) send(v any) {
	c.t.Helper()
	raw, _ := json.Marshal(v)
	c.sendRaw(raw)
}

func (c *client) sendRaw(raw []byte) {
	c.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := c.ws.Write(ctx, websocket.MessageText, raw); err != nil {
		c.t.Fatalf("write: %v", err)
	}
}

type frame struct {
	T         string `json:"t"`
	Note      string `json:"note"`
	Data      string `json:"data"`
	Head      int64  `json:"head"`
	Ref       string `json:"ref"`
	Reason    string `json:"reason"`
	Recovered string `json:"recovered_note_id"`
	From      string `json:"from"`
	UserID    string `json:"user_id"`
	Email     string `json:"email"`
	Users     []struct {
		UserID string `json:"user_id"`
		Email  string `json:"email"`
	} `json:"users"`
	raw []byte
}

// next reads one frame; it fails the test on a timeout or a close.
// Presence frames (P5) are skipped unless the test asks for them with presence().
func (c *client) next() frame {
	c.t.Helper()
	for {
		f, err := c.read(5 * time.Second)
		if err != nil {
			c.t.Fatalf("read: %v", err)
		}
		if f.T != "presence" {
			return f
		}
	}
}

// presence reads frames until a presence frame for note arrives and returns its emails, sorted.
func (c *client) presence(note string) []string {
	c.t.Helper()
	for {
		f, err := c.read(5 * time.Second)
		if err != nil {
			c.t.Fatalf("waiting for presence: %v", err)
		}
		if f.T == "presence" && f.Note == note {
			var out []string
			for _, u := range f.Users {
				out = append(out, u.Email)
			}
			return out
		}
	}
}

var errQuiet = fmt.Errorf("no frame in time")

// read returns the next frame, errQuiet when none arrives within d, or the close error.
func (c *client) read(d time.Duration) (frame, error) {
	var raw []byte
	select {
	case r, ok := <-c.frames:
		if !ok {
			return frame{}, c.err
		}
		raw = r
	case <-time.After(d):
		return frame{}, errQuiet
	}
	var f frame
	if err := json.Unmarshal(raw, &f); err != nil {
		c.t.Fatalf("server frame is not JSON: %v", err)
	}
	f.raw = raw
	return f, nil
}

// closed waits for the socket to be closed and returns the close code.
func (c *client) closed(d time.Duration) websocket.StatusCode {
	c.t.Helper()
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		_, err := c.read(time.Until(deadline))
		if err != nil && err != errQuiet {
			return websocket.CloseStatus(err)
		}
	}
	c.t.Fatal("the socket was not closed in time")
	return 0
}

// quiet asserts that no frame arrives within d.
func (c *client) quiet(d time.Duration) {
	c.t.Helper()
	if f, err := c.read(d); err == nil {
		c.t.Fatalf("unexpected frame %s", f.raw)
	} else if err != errQuiet {
		c.t.Fatalf("the socket closed (%d) instead of staying quiet", websocket.CloseStatus(err))
	}
}

func (c *client) ping() {
	c.t.Helper()
	c.send(map[string]any{"t": "ping"})
	if f := c.next(); f.T != "pong" {
		c.t.Fatalf("want pong, got %s", f.raw)
	}
}

func (c *client) open(note string, sv []byte) frame {
	c.t.Helper()
	m := map[string]any{"t": "open", "note": note}
	if sv != nil {
		m["sv"] = base64.StdEncoding.EncodeToString(sv)
	}
	c.send(m)
	return c.next()
}

func (c *client) update(note string, data []byte, ref string) {
	c.t.Helper()
	c.send(map[string]any{"t": "update", "note": note, "data": base64.StdEncoding.EncodeToString(data), "ref": ref})
}

func decode(t *testing.T, s string) []byte {
	t.Helper()
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func textOf(t *testing.T, parts ...[]byte) string {
	t.Helper()
	engine := yjs.New()
	merged := parts[0]
	if len(parts) > 1 {
		m, err := engine.Merge(parts)
		if err != nil {
			t.Fatal(err)
		}
		merged = m
	}
	text, err := engine.PlainText(merged, "content")
	if err != nil {
		t.Fatal(err)
	}
	return text
}

func TestAuthMustArriveFirstAndInTime(t *testing.T) {
	e := newEnv(t, live.Config{AuthTimeout: 300 * time.Millisecond}, 0)
	tok := e.token(e.alice)

	// Nothing sent: 4001 after the timeout.
	if code := e.dial("").closed(3 * time.Second); code != live.CodeAuthFailed {
		t.Errorf("no auth: close %d, want 4001", code)
	}
	// A token in the URL is ignored: still 4001.
	if code := e.dial("?token=" + tok).closed(3 * time.Second); code != live.CodeAuthFailed {
		t.Errorf("token in URL: close %d, want 4001", code)
	}
	// Another frame first: 4005.
	c := e.dial("")
	c.send(map[string]any{"t": "open", "note": noteA})
	if code := c.closed(3 * time.Second); code != live.CodeInvalidFrame {
		t.Errorf("open before auth: close %d, want 4005", code)
	}
	// A bad token: 4001.
	if code := e.authed("ns_not-a-real-token-at-all").closed(3 * time.Second); code != live.CodeAuthFailed {
		t.Errorf("bad token: close %d, want 4001", code)
	}
	// Junk before auth: 4005.
	c = e.dial("")
	c.sendRaw([]byte("not json"))
	if code := c.closed(3 * time.Second); code != live.CodeInvalidFrame {
		t.Errorf("junk: close %d, want 4005", code)
	}
	// A good token works, and a second auth frame is invalid.
	c = e.authed(tok)
	c.ping()
	c.send(map[string]any{"t": "auth", "token": tok})
	if code := c.closed(3 * time.Second); code != live.CodeInvalidFrame {
		t.Errorf("second auth: close %d, want 4005", code)
	}
}

func TestOldClientVersionIsClosedWith4426(t *testing.T) {
	e := newEnv(t, live.Config{MinAppVersion: "2.0.0"}, 0)
	tok := e.token(e.alice)
	c := e.dial("")
	c.send(map[string]any{"t": "auth", "token": tok, "client_version": "1.9.9"})
	if code := c.closed(3 * time.Second); code != live.CodeUpgradeRequire {
		t.Errorf("old version: close %d, want 4426", code)
	}
	c = e.dial("")
	c.send(map[string]any{"t": "auth", "token": tok})
	if code := c.closed(3 * time.Second); code != live.CodeUpgradeRequire {
		t.Errorf("no version: close %d, want 4426", code)
	}
	c = e.dial("")
	c.send(map[string]any{"t": "auth", "token": tok, "client_version": "2.0.0"})
	c.ping()
}

func TestOpenIsDeniedTheSameWayForAForeignAndAMissingNote(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	e.note(e.alice, noteA)
	c := e.authed(e.token(e.bob))
	foreign := c.open(noteA, nil)
	gone := c.open(missing, nil)
	if foreign.T != "denied" || gone.T != "denied" {
		t.Fatalf("got %s and %s", foreign.raw, gone.raw)
	}
	if strings.Replace(string(foreign.raw), noteA, missing, 1) != string(gone.raw) {
		t.Errorf("the two denials differ: %s vs %s", foreign.raw, gone.raw)
	}
	// An update to a note that was not opened is refused the same way; nothing is stored.
	c.update(noteA, yjstest.Updates(t, "formatted-sample")[0], "r1")
	if f := c.next(); f.T != "denied" || f.Note != noteA {
		t.Fatalf("update to a foreign note: %s", f.raw)
	}
	var n int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM yjs_updates`).Scan(&n)
	if n != 0 {
		t.Fatalf("%d rows stored", n)
	}
	c.ping() // the socket stays open
}

func TestSyncSendsTheStateOrTheDiffForAStateVector(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	e.note(e.alice, noteA)
	updates := yjstest.Updates(t, "deletes-and-image")
	tok := e.token(e.alice)
	scope, _ := permission.ScopeFor(e.alice)
	for _, u := range updates {
		if _, err := e.body.Append(context.Background(), scope, noteA, u, "", ""); err != nil {
			t.Fatal(err)
		}
	}
	want := textOf(t, updates...)

	c := e.authed(tok)
	full := c.open(noteA, nil)
	if full.T != "sync" || full.Note != noteA || full.Head == 0 {
		t.Fatalf("open: %s", full.raw)
	}
	if got := textOf(t, decode(t, full.Data)); got != want {
		t.Fatalf("full sync text %q, want %q", got, want)
	}

	// A client that has the first update gets only what it lacks.
	engine := yjs.New()
	sv, err := engine.StateVector(updates[0])
	if err != nil {
		t.Fatal(err)
	}
	c2 := e.authed(tok)
	diff := c2.open(noteA, sv)
	if diff.T != "sync" || diff.Head != full.Head {
		t.Fatalf("open with sv: %s", diff.raw)
	}
	if len(decode(t, diff.Data)) >= len(decode(t, full.Data)) {
		t.Errorf("the diff (%d bytes) is not smaller than the full state (%d)", len(decode(t, diff.Data)), len(decode(t, full.Data)))
	}
	if got := textOf(t, updates[0], decode(t, diff.Data)); got != want {
		t.Fatalf("first update + diff = %q, want %q", got, want)
	}

	// An empty note syncs to an empty document.
	e.note(e.alice, noteB)
	empty := c.open(noteB, nil)
	if empty.T != "sync" || empty.Head != 0 {
		t.Fatalf("empty note: %s", empty.raw)
	}
}

func TestUpdatesAreAckedAndRelayedToTheOtherSocketsAfterCommit(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	e.note(e.alice, noteA)
	e.note(e.bob, noteB)
	tok := e.token(e.alice)
	phone, tablet, other := e.authed(tok), e.authed(e.token(e.alice)), e.authed(e.token(e.bob))
	phone.open(noteA, nil)
	tablet.open(noteA, nil)
	other.open(noteB, nil)

	u := yjstest.Updates(t, "formatted-sample")[0]
	phone.update(noteA, u, "edit-1")
	ack := phone.next()
	if ack.T != "ack" || ack.Ref != "edit-1" || ack.Head == 0 {
		t.Fatalf("ack: %s", ack.raw)
	}
	relayed := tablet.next()
	if relayed.T != "update" || relayed.Note != noteA || relayed.Data != base64.StdEncoding.EncodeToString(u) {
		t.Fatalf("relay: %s", relayed.raw)
	}
	var stored []byte
	if err := e.pool.QueryRow(context.Background(), `SELECT data FROM yjs_updates WHERE id = $1`, ack.Head).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if base64.StdEncoding.EncodeToString(stored) != relayed.Data {
		t.Fatal("relayed bytes differ from the stored bytes")
	}
	phone.quiet(300 * time.Millisecond) // the sender does not get its own update back
	other.quiet(100 * time.Millisecond) // another user's socket gets nothing

	// After close_note the tablet no longer receives the note.
	tablet.send(map[string]any{"t": "close_note", "note": noteA})
	tablet.ping()
	phone.update(noteA, yjstest.Updates(t, "formatted-sample")[0], "edit-2")
	if f := phone.next(); f.T != "ack" {
		t.Fatalf("second ack: %s", f.raw)
	}
	tablet.quiet(300 * time.Millisecond)

	// A malformed update is rejected without closing the socket.
	phone.update(noteA, []byte("not a yjs update"), "bad")
	if f := phone.next(); f.T != "rejected" || f.Reason != "invalid" || f.Ref != "bad" {
		t.Fatalf("malformed: %s", f.raw)
	}
	phone.ping()
}

func TestLogoutLogoutAllAndPasswordResetCloseSocketsAtOnce(t *testing.T) {
	e := newEnv(t, live.Config{SessionCache: time.Hour}, 0) // only the notification can close them
	tokA, tokB := e.token(e.alice), e.token(e.alice)
	a, b, bobs := e.authed(tokA), e.authed(tokB), e.authed(e.token(e.bob))
	a.ping()
	b.ping()
	bobs.ping()

	// Logout of session A closes only A's socket.
	if status := e.post("/v1/auth/logout", tokA); status != http.StatusNoContent {
		t.Fatalf("logout: %d", status)
	}
	if code := a.closed(3 * time.Second); code != live.CodeSessionEnded {
		t.Errorf("logout: close %d, want 4002", code)
	}
	b.ping()

	// logout-all closes every socket of the user, not other users'.
	tokC := e.token(e.alice)
	c := e.authed(tokC)
	c.ping()
	if status := e.post("/v1/auth/logout-all", tokB); status != http.StatusNoContent {
		t.Fatalf("logout-all: %d", status)
	}
	for name, s := range map[string]*client{"b": b, "c": c} {
		if code := s.closed(3 * time.Second); code != live.CodeSessionEnded {
			t.Errorf("logout-all, socket %s: close %d, want 4002", name, code)
		}
	}
	bobs.ping()

	// A password reset by the operator CLI (another code path, as from another process).
	adminEnv := &admin.Env{Pool: e.pool, Audit: audit.New(io.Discard)}
	if err := admin.ResetPassword(context.Background(), adminEnv, "bob@example.test", "a brand new password here"); err != nil {
		t.Fatal(err)
	}
	if code := bobs.closed(3 * time.Second); code != live.CodeSessionEnded {
		t.Errorf("password reset: close %d, want 4002", code)
	}
}

func TestEveryFrameRevalidatesTheSession(t *testing.T) {
	// No session cache: this is the hub's own re-check (in production the cache in front of it
	// is told about every announced revocation; an unannounced end is seen within its 30 s).
	e := newEnvCached(t, live.Config{SessionCache: 50 * time.Millisecond}, 0, 0)
	tok := e.token(e.alice)
	c := e.authed(tok)
	c.ping()
	// Revoked behind the hub's back (no notification): the next frame after the cache period closes it.
	if _, err := e.pool.Exec(context.Background(), `UPDATE sessions SET revoked_at = now()`); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	c.send(map[string]any{"t": "ping"})
	if code := c.closed(3 * time.Second); code != live.CodeSessionEnded {
		t.Errorf("revoked session: close %d, want 4002", code)
	}
	// Expiry is caught the same way.
	tok = e.token(e.alice)
	c = e.authed(tok)
	c.ping()
	if _, err := e.pool.Exec(context.Background(), `UPDATE sessions SET refresh_expires_at = now() WHERE revoked_at IS NULL`); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	c.send(map[string]any{"t": "ping"})
	if code := c.closed(3 * time.Second); code != live.CodeSessionEnded {
		t.Errorf("expired session: close %d, want 4002", code)
	}
}

// The auth frame carries the access token (a JWT): the signature, the issuer and the expiry are
// checked, then that the token's session is alive and belongs to the token's user. Every refusal
// is the same 4001.
func TestSocketAuthWithJWT(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	p := e.pair(e.alice)

	c := e.authed(p.AccessToken)
	c.ping()
	if !strings.HasPrefix(p.AccessToken, "eyJ") || strings.Count(p.AccessToken, ".") != 2 {
		t.Fatalf("the auth token is meant to be a JWT: %.12s...", p.AccessToken)
	}

	ended := e.pair(e.alice)
	if err := e.sessions.Revoke(context.Background(), ended.SessionID); err != nil {
		t.Fatal(err)
	}
	bobsSession := e.pair(e.bob)
	server := e.signer(e.key, 0)
	otherKey := make([]byte, 32)
	if _, err := cryptorand.Read(otherKey); err != nil {
		t.Fatal(err)
	}
	issue := func(tokens *auth.Tokens, user, session string) string {
		t.Helper()
		tok, _, err := tokens.Issue(user, session)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	dot := strings.LastIndex(p.AccessToken, ".")
	tampered := []byte(p.AccessToken)
	tampered[dot-2] ^= 0x01 // inside the claims part: the signature no longer matches
	refused := map[string]string{
		"ended session":              ended.AccessToken,
		"another key":                issue(e.signer(otherKey, 0), e.alice, p.SessionID),
		"expired":                    issue(e.signer(e.key, -auth.AccessLifetime-time.Minute), e.alice, p.SessionID),
		"another user's session":     issue(server, e.alice, bobsSession.SessionID),
		"user of another session":    issue(server, e.bob, p.SessionID),
		"unknown session":            issue(server, e.alice, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"),
		"tampered":                   string(tampered),
		"the refresh token":          p.RefreshToken,
		"an old opaque token":        "ns_" + strings.Repeat("A", 43),
		"not a token":                "x",
		"longest accepted, but junk": strings.Repeat("a", 1024),
	}
	for name, tok := range refused {
		if code := e.authed(tok).closed(3 * time.Second); code != live.CodeAuthFailed {
			t.Errorf("%s: close %d, want 4001", name, code)
		}
	}
	// A token longer than any access token is not a valid auth frame at all.
	if code := e.authed(p.AccessToken + strings.Repeat("A", 1025-len(p.AccessToken))).closed(3 * time.Second); code != live.CodeInvalidFrame {
		t.Errorf("oversized token: close %d, want 4005", code)
	}
	// The good socket was not disturbed by any of this.
	c.ping()
}

// The socket outlives its access token: only the end of the session closes it, not the token's
// 15-minute expiry. (The app refreshes its tokens over HTTP; the socket is not re-authenticated.)
func TestSocketSurvivesTokenExpiry(t *testing.T) {
	e := newEnv(t, live.Config{SessionCache: 50 * time.Millisecond}, 0) // re-checked on every frame below
	e.note(e.alice, noteA)
	tokW, tokR := e.token(e.alice), e.token(e.alice)
	writer, reader := e.authed(tokW), e.authed(tokR)
	if f := writer.open(noteA, nil); f.T != "sync" {
		t.Fatalf("writer open: %s", f.raw)
	}
	if f := reader.open(noteA, nil); f.T != "sync" {
		t.Fatalf("reader open: %s", f.raw)
	}

	e.clock.advance(16 * time.Minute)
	// The clock really moved past the tokens' expiry: neither can sign in anything new.
	if code := e.authed(tokW).closed(3 * time.Second); code != live.CodeAuthFailed {
		t.Fatalf("a new socket with the expired token: close %d, want 4001", code)
	}
	if status := e.post("/v1/auth/logout", tokW); status != http.StatusUnauthorized {
		t.Fatalf("the expired token over HTTP: %d, want 401", status)
	}

	// The open sockets still work and still relay.
	writer.ping()
	reader.ping()
	update := yjstest.Updates(t, "typing-history")[0]
	writer.update(noteA, update, "after-expiry")
	if f := writer.next(); f.T != "ack" || f.Ref != "after-expiry" {
		t.Fatalf("writer after expiry: %s", f.raw)
	}
	if f := reader.next(); f.T != "update" || f.Note != noteA || f.Data != base64.StdEncoding.EncodeToString(update) {
		t.Fatalf("reader after expiry: %s", f.raw)
	}
	e.clock.advance(2 * time.Hour) // many token lifetimes later
	reader.ping()
	writer.ping()
}

// Sign out everywhere closes every socket of the user with 4002, also those whose access token
// expired long ago, and only that user's.
func TestSocketClosedOnLogoutAll(t *testing.T) {
	e := newEnv(t, live.Config{SessionCache: time.Hour}, 0) // only the announcement can close them
	phone, laptop, bobs := e.authed(e.token(e.alice)), e.authed(e.token(e.alice)), e.authed(e.token(e.bob))
	phone.ping()
	laptop.ping()
	bobs.ping()

	e.clock.advance(20 * time.Minute) // every token above has expired; the sockets stay open
	phone.ping()
	fresh := e.token(e.alice) // the app's current access token, after a refresh
	tablet := e.authed(fresh)
	tablet.ping()
	if status := e.post("/v1/auth/logout-all", fresh); status != http.StatusNoContent {
		t.Fatalf("logout-all: %d", status)
	}
	for name, s := range map[string]*client{"phone": phone, "laptop": laptop, "tablet": tablet} {
		if code := s.closed(3 * time.Second); code != live.CodeSessionEnded {
			t.Errorf("%s: close %d, want 4002", name, code)
		}
	}
	bobs.ping()
	// The ended sessions cannot sign in a socket again.
	if code := e.authed(fresh).closed(3 * time.Second); code != live.CodeAuthFailed {
		t.Errorf("a token of an ended session: close %d, want 4001", code)
	}
}

func TestADeletedNoteIsDeniedAndUnfollowedWithoutClosingTheSocket(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	e.note(e.alice, noteA)
	e.note(e.alice, noteB)
	tok := e.token(e.alice)
	a, b := e.authed(tok), e.authed(tok)
	a.open(noteA, nil)
	b.open(noteA, nil)
	b.open(noteB, nil)

	// The note is deleted (the delete path tells the hub, task T27).
	if _, err := e.pool.Exec(context.Background(), `UPDATE notes SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1`, noteA); err != nil {
		t.Fatal(err)
	}
	e.hub.NoteGone(noteA)
	for name, s := range map[string]*client{"a": a, "b": b} {
		if f := s.next(); f.T != "denied" || f.Note != noteA {
			t.Fatalf("%s: %s", name, f.raw)
		}
	}
	// Further updates for it are refused; the socket and the other note keep working.
	a.update(noteA, yjstest.Updates(t, "formatted-sample")[0], "late")
	if f := a.next(); f.T != "denied" {
		t.Fatalf("update after denial: %s", f.raw)
	}
	a.ping()
	if f := a.open(noteA, nil); f.T != "denied" {
		t.Fatalf("re-open of a deleted note: %s", f.raw)
	}

	// A follower that was not told (a race) and sends an update gets "rejected: deleted" and a denial.
	if _, err := e.pool.Exec(context.Background(), `UPDATE notes SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1`, noteB); err != nil {
		t.Fatal(err)
	}
	b.update(noteB, yjstest.Updates(t, "formatted-sample")[0], "r9")
	rejected := b.next()
	if rejected.T != "rejected" || rejected.Reason != "deleted" || rejected.Ref != "r9" || rejected.Recovered == "" {
		t.Fatalf("update to a deleted note: %s", rejected.raw)
	}
	if f := b.next(); f.T != "denied" || f.Note != noteB {
		t.Fatalf("denial after rejected: %s", f.raw)
	}
	b.ping()
	var n int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM yjs_updates WHERE note_id IN ($1, $2)`, noteA, noteB).Scan(&n)
	if n != 0 {
		t.Fatalf("%d rows stored for deleted notes", n)
	}
	// The edit is in the recovered copy, which the socket can open.
	if f := b.open(rejected.Recovered, nil); f.T != "sync" || f.Head == 0 {
		t.Fatalf("open the recovered copy: %s", f.raw)
	}
}

func TestSocketsOutliveTheHTTPServerReadTimeout(t *testing.T) {
	e := newEnv(t, live.Config{}, 300*time.Millisecond)
	c := e.authed(e.token(e.alice))
	c.ping()
	time.Sleep(800 * time.Millisecond)
	c.ping()
}

func TestUpdatesCommittedDuringOpenAreNotMissed(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	e.note(e.alice, noteA)
	tok := e.token(e.alice)
	writer := e.authed(tok)
	writer.open(noteA, nil)
	updates := yjstest.Updates(t, "typing-history")[:60]
	done := make(chan struct{})
	go func() {
		defer close(done)
		for i, u := range updates {
			time.Sleep(30 * time.Millisecond) // stay under the 50 frames per second limit
			writer.update(noteA, u, fmt.Sprint(i))
		}
	}()
	// Readers open while the writer types; each must end with every update.
	var readers []*client
	for i := 0; i < 4; i++ {
		r := e.authed(tok)
		readers = append(readers, r)
		time.Sleep(200 * time.Millisecond)
		r.send(map[string]any{"t": "open", "note": noteA})
	}
	<-done
	acks := 0
	for acks < len(updates) {
		if f := writer.next(); f.T == "ack" {
			acks++
		}
	}
	want := textOf(t, updates...)
	for i, r := range readers {
		var parts [][]byte
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			f, err := r.read(500 * time.Millisecond)
			if err != nil {
				break
			}
			if f.T == "sync" || f.T == "update" {
				parts = append(parts, decode(t, f.Data))
			}
		}
		if len(parts) == 0 {
			t.Fatalf("reader %d got nothing", i)
		}
		if got := textOf(t, parts...); got != want {
			t.Errorf("reader %d ended with %q, want %q", i, got, want)
		}
	}
}

// P4 (S9): a recipient follows a shared note live; when the share ends, only the recipient's
// sockets are denied and stop receiving the owner's edits, and they cannot open or push again.
func TestARevokedRecipientIsDeniedLiveAndTheOwnerIsNot(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	ctx := context.Background()
	e.note(e.alice, noteA)
	const team = "77777777-7777-4777-8777-777777777777"
	for _, q := range []string{
		`INSERT INTO teams (id, name, created_by) VALUES ('` + team + `', 'Crew', '` + e.alice + `')`,
		`INSERT INTO team_members (team_id, user_id, role) VALUES ('` + team + `', '` + e.alice + `', 'owner'), ('` + team + `', '` + e.bob + `', 'member')`,
		`INSERT INTO shares (note_id, recipient_id, team_id, shared_by) VALUES ('` + noteA + `', '` + e.bob + `', '` + team + `', '` + e.alice + `')`,
	} {
		if _, err := e.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	owner, recipient := e.authed(e.token(e.alice)), e.authed(e.token(e.bob))
	if f := owner.open(noteA, nil); f.T != "sync" {
		t.Fatalf("owner open: %s", f.raw)
	}
	if f := recipient.open(noteA, nil); f.T != "sync" {
		t.Fatalf("recipient open: %s", f.raw)
	}
	updates := yjstest.Updates(t, "typing-history")
	owner.update(noteA, updates[0], "o1")
	owner.next() // the owner's ack
	if f := recipient.next(); f.T != "update" || f.Note != noteA {
		t.Fatalf("the recipient must receive the owner's edit: %s", f.raw)
	}

	scope, err := permission.ScopeFor(e.alice)
	if err != nil {
		t.Fatal(err)
	}
	svc := shares.New(e.pool, permission.New(), nil)
	svc.SetNotifier(e.hub)
	if err := svc.Remove(ctx, scope, noteA, e.bob); err != nil {
		t.Fatal(err)
	}
	if f := recipient.next(); f.T != "denied" || f.Note != noteA {
		t.Fatalf("the recipient must be denied: %s", f.raw)
	}
	owner.update(noteA, updates[1], "o2")
	if f := owner.next(); f.T == "denied" {
		t.Fatalf("the owner must keep the note: %s", f.raw)
	}
	recipient.quiet(300 * time.Millisecond)
	recipient.update(noteA, updates[2], "r1")
	if f := recipient.next(); f.T != "denied" {
		t.Fatalf("a push after the revoke: %s", f.raw)
	}
	if f := recipient.open(noteA, nil); f.T != "denied" {
		t.Fatalf("a re-open after the revoke: %s", f.raw)
	}
}

// share makes a team with owner and recipient and shares note through it (P4 rows, by SQL).
func (e *env) share(note, owner string, recipients ...string) {
	e.t.Helper()
	team := fmt.Sprintf("7777%04x-7777-4777-8777-777777777777", len(recipients)) // unique enough per test
	q := []string{
		`INSERT INTO teams (id, name, created_by) VALUES ('` + team + `', 'Crew', '` + owner + `') ON CONFLICT DO NOTHING`,
		`INSERT INTO team_members (team_id, user_id, role) VALUES ('` + team + `', '` + owner + `', 'owner') ON CONFLICT DO NOTHING`,
	}
	for _, r := range recipients {
		q = append(q,
			`INSERT INTO team_members (team_id, user_id, role) VALUES ('`+team+`', '`+r+`', 'member') ON CONFLICT DO NOTHING`,
			`INSERT INTO shares (note_id, recipient_id, team_id, shared_by) VALUES ('`+note+`', '`+r+`', '`+team+`', '`+owner+`')`)
	}
	for _, s := range q {
		if _, err := e.pool.Exec(context.Background(), s); err != nil {
			e.t.Fatal(err)
		}
	}
}

// P5 (R4.AC3): everyone with the note open sees who else has it open; a refused socket never
// shows up; leaving (close_note or a lost socket) is announced.
func TestPresenceShowsWhoHasTheNoteOpen(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	carol := e.addUser("carol")
	e.note(e.alice, noteA)
	e.share(noteA, e.alice, e.bob)
	a, b := e.authed(e.token(e.alice)), e.authed(e.token(e.bob))
	if f := a.open(noteA, nil); f.T != "sync" {
		t.Fatalf("alice open: %s", f.raw)
	}
	if f := b.open(noteA, nil); f.T != "sync" {
		t.Fatalf("bob open: %s", f.raw)
	}
	want := "alice@example.test,bob@example.test"
	if got := strings.Join(a.presence(noteA), ","); got != want {
		t.Errorf("alice sees %s", got)
	}
	if got := strings.Join(b.presence(noteA), ","); got != want {
		t.Errorf("bob sees %s", got)
	}
	// Carol has no access: she is denied and never listed.
	c := e.authed(e.token(carol))
	if f := c.open(noteA, nil); f.T != "denied" {
		t.Fatalf("carol open: %s", f.raw)
	}
	if f, err := a.read(300 * time.Millisecond); err == nil && f.T == "presence" {
		t.Errorf("a refused socket changed presence: %s", f.raw)
	}
	// Bob's second device changes nothing (presence is per person).
	b2 := e.authed(e.token(e.bob))
	b2.open(noteA, nil)
	if f, err := a.read(300 * time.Millisecond); err == nil && f.T == "presence" && len(f.Users) != 2 {
		t.Errorf("a second device: %s", f.raw)
	}
	b2.ws.CloseNow()
	b.send(map[string]any{"t": "close_note", "note": noteA})
	// Frames for the steps above may come first; the last one says only alice is left.
	got := ""
	for i := 0; i < 5 && got != "alice@example.test"; i++ {
		got = strings.Join(a.presence(noteA), ",")
	}
	if got != "alice@example.test" {
		t.Errorf("after bob left, alice sees %s", got)
	}
}

// P5 exit gate (R4.AC1): an edit reaches the other person's socket within 2 seconds. Measured
// over the real server and database: 100 sequential updates from the owner, timed until the
// recipient receives each one, at typing pace. The gate is the worst case; the median and p95 are
// logged.
func TestCoEditLatencyGateIsUnderTwoSeconds(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	e.note(e.alice, noteA)
	e.share(noteA, e.alice, e.bob)
	writer, reader := e.authed(e.token(e.alice)), e.authed(e.token(e.bob))
	writer.open(noteA, nil)
	reader.open(noteA, nil)
	updates := yjstest.Updates(t, "typing-history")
	n := 100
	if len(updates) < n {
		n = len(updates)
	}
	var lat []time.Duration
	for i := 0; i < n; i++ {
		// Typing pace (20 updates a second), under the 50 frames a second socket limit.
		time.Sleep(50 * time.Millisecond)
		start := time.Now()
		writer.update(noteA, updates[i], fmt.Sprintf("u%d", i))
		for {
			f, err := reader.read(5 * time.Second)
			if err != nil {
				w, _ := writer.read(time.Second)
				t.Fatalf("update %d never reached the reader (%v); writer got %s", i, err, w.raw)
			}
			if f.T == "update" && f.Note == noteA {
				break
			}
		}
		lat = append(lat, time.Since(start))
		if f := writer.next(); f.T != "ack" {
			t.Fatalf("writer: %s", f.raw)
		}
	}
	sort.Slice(lat, func(i, j int) bool { return lat[i] < lat[j] })
	median, p95, worst := lat[len(lat)/2], lat[len(lat)*95/100], lat[len(lat)-1]
	t.Logf("co-edit latency over %d updates: median %v, p95 %v, max %v", n, median, p95, worst)
	if worst >= 2*time.Second {
		t.Fatalf("an edit took %v to reach the other person (gate: 2 s)", worst)
	}
}

// cursorFrom reads frames until a cursor frame for note arrives.
func (c *client) cursorFrom(note string) frame {
	c.t.Helper()
	for {
		f, err := c.read(5 * time.Second)
		if err != nil {
			c.t.Fatalf("waiting for a cursor: %v", err)
		}
		if f.T == "cursor" && f.Note == note {
			return f
		}
	}
}

// P11: a cursor goes to the other sockets that have the note open, never back to the sender, and
// never from or to a socket without access. It is opaque to the server and size-limited.
func TestCursorsReachOnlyTheOthersWithTheNoteOpen(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	carol := e.addUser("carol")
	e.note(e.alice, noteA)
	e.share(noteA, e.alice, e.bob)
	a, b := e.authed(e.token(e.alice)), e.authed(e.token(e.bob))
	a.open(noteA, nil)
	b.open(noteA, nil)
	data := base64.StdEncoding.EncodeToString([]byte(`{"anchor":1,"head":2}`))

	a.send(map[string]any{"t": "cursor", "note": noteA, "data": data})
	f := b.cursorFrom(noteA)
	if f.Email != "alice@example.test" || f.UserID != e.alice || f.Data != data || f.From == "" {
		t.Errorf("bob got %s", f.raw)
	}
	for {
		g, err := a.read(300 * time.Millisecond)
		if err != nil {
			break
		}
		if g.T == "cursor" {
			t.Fatalf("the sender got its own cursor: %s", g.raw)
		}
	}

	// Carol cannot follow the note: her cursor is dropped, and she gets none.
	c := e.authed(e.token(carol))
	c.open(noteA, nil)
	c.send(map[string]any{"t": "cursor", "note": noteA, "data": data})
	b.send(map[string]any{"t": "cursor", "note": noteA, "data": ""}) // bob clears his cursor
	if g := a.cursorFrom(noteA); g.Email != "bob@example.test" || g.Data != "" {
		t.Errorf("alice got %s (carol's cursor must not arrive)", g.raw)
	}
	if g, err := c.read(300 * time.Millisecond); err == nil && g.T == "cursor" {
		t.Errorf("carol got a cursor: %s", g.raw)
	}

	// A cursor larger than 512 bytes is an invalid frame.
	a.send(map[string]any{"t": "cursor", "note": noteA, "data": base64.StdEncoding.EncodeToString(make([]byte, 513))})
	if code := a.closed(5 * time.Second); code != live.CodeInvalidFrame {
		t.Errorf("oversized cursor: close %d", code)
	}
}
