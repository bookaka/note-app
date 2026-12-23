//go:build integration

package httpapi_test

import (
	"context"
	cryptorand "crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"note/api/internal/account"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	_ "time/tzdata" // Asia/Ho_Chi_Minh without a system zone database

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"

	"note/api/internal/admin"
	"note/api/internal/ai"
	"note/api/internal/apitest"
	"note/api/internal/attachments"
	"note/api/internal/audit"
	"note/api/internal/auth"
	"note/api/internal/bodysync"
	"note/api/internal/comments"
	"note/api/internal/db"
	"note/api/internal/diagnostics"
	"note/api/internal/folders"
	"note/api/internal/httpapi"
	"note/api/internal/lifecycle"
	"note/api/internal/links"
	"note/api/internal/live"
	"note/api/internal/logx"
	"note/api/internal/notes"
	"note/api/internal/notices"
	"note/api/internal/permission"
	"note/api/internal/push"
	"note/api/internal/recall"
	"note/api/internal/recall/recalltest"
	"note/api/internal/shares"
	"note/api/internal/signup"
	"note/api/internal/teams"
	"note/api/internal/testdb"
	"note/api/internal/useritems"
	"note/api/internal/yjs"
)

const (
	ownerPassword = "correct horse battery"
	testCost      = 4 // bcrypt cost for tests only
)

type authEnv struct {
	pool     *pgxpool.Pool
	body     *bodysync.Service
	life     *lifecycle.Service
	auditOut *syncBuffer
	gone     *goneRecorder
	client   *apitest.Client
	handler  http.Handler // what client talks to; tests wrap it to inject a fault
	sessions *auth.PGSessions
	// signIn lets a test run code between the sign-in's account lookup (the hash it will verify)
	// and the session insert.
	signIn   *signInHook
	throttle *auth.Throttle
	signup   *signup.Service
	mailbox  *mailbox
	clock    *time.Time // the sign-in throttle's clock
	// sessionTime moves the session store's and the access tokens' clock: real time plus this offset.
	sessionTime *atomic.Int64
	teams       *teams.Service
	attach      *attachments.Service
	aiProvider  *recordingProvider
	recallIndex *recall.Indexer
}

func newAuthEnv(t *testing.T) authEnv {
	t.Helper()
	return newAuthEnvOn(t, testdb.New(t), auth.AliveCacheTTL)
}

// newAuthEnvOn wires the server as cmd/api does: access tokens verified by their own Tokens, the
// session check behind the alive cache, and the live hub's revoke listener telling the cache
// about every revocation (also those made by another process).
func newAuthEnvOn(t *testing.T, pool *pgxpool.Pool, aliveTTL time.Duration) authEnv {
	t.Helper()
	offset := &atomic.Int64{}
	sessionNow := func() time.Time { return time.Now().Add(time.Duration(offset.Load())) }
	key := make([]byte, 32)
	if _, err := cryptorand.Read(key); err != nil {
		t.Fatal(err)
	}
	sessions, err := auth.NewPGSessions(pool, key, sessionNow)
	if err != nil {
		t.Fatal(err)
	}
	tokens, err := auth.NewTokens(key, sessionNow)
	if err != nil {
		t.Fatal(err)
	}
	alive := auth.NewAliveCache(sessions, aliveTTL)
	log := logx.New(io.Discard, slog.LevelError)
	hub := live.New(live.Config{}, tokens, alive, bodysync.New(pool, permission.New(), yjs.New()), log)
	hub.AddRevokeObserver(alive)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(func() {
		cancel()
		hub.Shutdown()
	})
	if err := hub.Listen(ctx, pool); err != nil {
		t.Fatal(err)
	}

	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.UTC)
	clock := &now
	throttle := auth.NewThrottle(func() time.Time { return *clock })
	hook := &signInHook{Accounts: auth.NewPGAccounts(pool)}
	handler, err := auth.NewBossHandler(hook, sessions, testCost)
	if err != nil {
		t.Fatal(err)
	}
	body := bodysync.New(pool, permission.New(), yjs.New())
	auditOut := &syncBuffer{}
	gone := &goneRecorder{}
	life := lifecycle.New(pool, permission.New(), body, audit.New(auditOut), log)
	life.SetNotifier(gone)
	folderSvc := folders.New(pool, permission.New())
	folderSvc.SetAudit(audit.New(auditOut))
	teamSvc := teams.New(pool, permission.New(), audit.New(auditOut))
	shareSvc := shares.New(pool, permission.New(), audit.New(auditOut))
	blobs, err := attachments.NewFSStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	attachSvc := attachments.New(pool, permission.New(), blobs, 30<<20)
	aiProvider := &recordingProvider{}
	aiSvc := ai.New(pool, permission.New(), yjs.New(), aiProvider, ai.Caps{Requests: 3, Tokens: 1_000_000})
	noteSvc := notes.New(pool, permission.New())
	recallEmb := &recalltest.Embedder{}
	recallSearcher := recall.NewSearcher(pool, recallEmb)
	aiSvc.WithRetriever(recallSearcher)
	mailbox := &mailbox{}
	signupSvc := signup.New(pool, mailbox, "https://notes.example.test", true, audit.New(auditOut), log)
	router := httpapi.NewRouter(httpapi.Deps{
		DB: pool, Tokens: tokens, Sessions: alive, Logger: log, ServerVersion: "test",
		Auth: &httpapi.AuthDeps{Accounts: auth.NewPGAccounts(pool), Store: sessions, Throttle: throttle, Boss: handler,
			Pool: pool, Audit: audit.New(auditOut), RefreshLimiter: auth.NewLimiter(time.Now, 1000, time.Minute)},
		Notes:       noteSvc,
		Folders:     folderSvc,
		Body:        body,
		Lifecycle:   life,
		Notices:     notices.New(pool),
		Teams:       teamSvc,
		Shares:      shareSvc,
		Attachments: attachSvc,
		AI:          aiSvc,
		Recall:      recallSearcher,
		Comments:    comments.New(pool, permission.New()),
		UserItems:   useritems.New(pool),
		Links:       links.New(links.NewPGStore(pool), noteSvc, body),
		Diagnostics: diagnostics.New(pool),
		Account:     account.New(pool, permission.New(), teamSvc, audit.New(auditOut)),
		Signup:      signupSvc,
		SignupLimits: httpapi.SignupLimiters{
			Address: auth.NewLimiter(time.Now, 1000, time.Minute), Email: auth.NewLimiter(time.Now, 3, time.Hour),
		},
		Phones: push.NewPhones(push.NewPGStore(pool), nil, log),
		TeamLimits: httpapi.TeamLimiters{
			Invite: auth.NewLimiter(time.Now, 1000, time.Hour), Public: auth.NewLimiter(time.Now, 1000, time.Minute),
		},
	})
	client := apitest.New(t, router.Handler())
	client.RemoteAddr = "198.51.100.1:5000"
	addUser(t, pool, "owner@example.test", "boss", ownerPassword, false)
	return authEnv{pool: pool, body: body, life: life, auditOut: auditOut, gone: gone, client: client, handler: router.Handler(), sessions: sessions, signIn: hook,
		throttle: throttle, clock: clock, sessionTime: offset, teams: teamSvc, attach: attachSvc, aiProvider: aiProvider,
		signup: signupSvc, mailbox: mailbox,
		recallIndex: recall.NewIndexer(pool, body, recallEmb, log, -time.Hour)}
}

// signInHook wraps the account lookup of the sign-in. After the next successful lookup it runs
// afterLookup once: the sign-in then holds the hash it read, and the test can change the password
// before the session is written.
type signInHook struct {
	auth.Accounts
	mu          sync.Mutex
	afterLookup func()
}

func (h *signInHook) FindByEmail(ctx context.Context, email string) (*auth.User, error) {
	u, err := h.Accounts.FindByEmail(ctx, email)
	h.mu.Lock()
	fn := h.afterLookup
	if err == nil {
		h.afterLookup = nil
	}
	h.mu.Unlock()
	if err == nil && fn != nil {
		fn()
	}
	return u, err
}

func (h *signInHook) after(fn func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.afterLookup = fn
}

// advanceSessions moves the session store's clock (and the access tokens') forward.
func (e authEnv) advanceSessions(d time.Duration) { e.sessionTime.Add(int64(d)) }

func addUser(t *testing.T, pool *pgxpool.Pool, email, username, password string, disabled bool) string {
	t.Helper()
	hash, err := bcrypt.GenerateFromPassword([]byte(password), testCost)
	if err != nil {
		t.Fatal(err)
	}
	var u any
	if username != "" {
		u = username
	}
	var id string
	err = pool.QueryRow(context.Background(),
		`INSERT INTO users (email, username, password_hash, disabled_at)
		 VALUES ($1, $2, $3, CASE WHEN $4 THEN now() END) RETURNING id::text`, email, u, string(hash), disabled).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

type pairOut struct {
	AccessToken      string `json:"access_token"`
	AccessExpiresAt  string `json:"access_expires_at"`
	RefreshToken     string `json:"refresh_token"`
	RefreshExpiresAt string `json:"refresh_expires_at"`
}

type loginOut struct {
	pairOut
	User struct {
		ID       string  `json:"id"`
		Email    string  `json:"email"`
		Username *string `json:"username"`
	} `json:"user"`
}

func login(t *testing.T, e authEnv, email, password string, headers ...string) apitest.Response {
	t.Helper()
	return e.client.Do("POST", "/v1/auth/login", map[string]string{"email": email, "password": password}, headers...)
}

func refresh(t *testing.T, e authEnv, refreshToken string) apitest.Response {
	t.Helper()
	return e.client.Do("POST", "/v1/auth/refresh", map[string]string{"refresh_token": refreshToken})
}

// signIn signs in as the owner and returns the pair.
func signIn(t *testing.T, e authEnv) loginOut {
	t.Helper()
	resp := login(t, e, "owner@example.test", ownerPassword)
	if resp.Status != http.StatusOK {
		t.Fatalf("login: %d %s", resp.Status, resp.Body)
	}
	var out loginOut
	resp.JSON(t, &out)
	return out
}

func bearer(token string) []string { return []string{"Authorization", "Bearer " + token} }

func errorShape(t *testing.T, resp apitest.Response) string {
	t.Helper()
	var body struct {
		Error struct{ Code, Message string } `json:"error"`
	}
	resp.JSON(t, &body)
	return body.Error.Code + "|" + body.Error.Message
}

func TestLoginByEmailGivesAWorkingToken(t *testing.T) {
	e := newAuthEnv(t)
	for _, email := range []string{"owner@example.test", "OWNER@EXAMPLE.TEST"} {
		resp := login(t, e, email, ownerPassword, "X-Client-Platform", "android")
		if resp.Status != http.StatusOK {
			t.Fatalf("login as %q: %d %s", email, resp.Status, resp.Body)
		}
		if resp.Header.Get("Cache-Control") != "no-store" {
			t.Errorf("Cache-Control = %q", resp.Header.Get("Cache-Control"))
		}
		var out loginOut
		resp.JSON(t, &out)
		if strings.Count(out.AccessToken, ".") != 2 || out.User.Email != "owner@example.test" { // an access token (JWT)
			t.Fatalf("login body: %s", resp.Body)
		}
		me := e.client.Do("GET", "/v1/me", nil, bearer(out.AccessToken)...)
		if me.Status != 200 {
			t.Fatalf("the token must work on /v1/me: %d %s", me.Status, me.Body)
		}
	}
	var label string
	if err := e.pool.QueryRow(context.Background(), `SELECT client_label FROM sessions LIMIT 1`).Scan(&label); err != nil || label != "android" {
		t.Errorf("the client platform should label the session: %q %v", label, err)
	}
}

func TestWrongPasswordAndUnknownUserGiveTheSameAnswer(t *testing.T) {
	e := newAuthEnv(t)
	addUser(t, e.pool, "gone@example.test", "gone", ownerPassword, true)
	answers := map[string]apitest.Response{
		"wrong password":   login(t, e, "owner@example.test", "nope nope nope"),
		"unknown user":     login(t, e, "nobody@example.test", "nope nope nope"),
		"disabled account": login(t, e, "gone@example.test", ownerPassword),
	}
	var first string
	for name, resp := range answers {
		if resp.Status != http.StatusUnauthorized {
			t.Errorf("%s: status %d", name, resp.Status)
		}
		var body struct {
			Error struct{ Code, Message string } `json:"error"`
		}
		resp.JSON(t, &body)
		shape := body.Error.Code + "|" + body.Error.Message
		if first == "" {
			first = shape
		} else if shape != first {
			t.Errorf("%s answers differently: %q vs %q", name, shape, first)
		}
		if strings.Contains(string(resp.Body), "token") {
			t.Errorf("%s: a failed login returned a token", name)
		}
	}
	var n int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM sessions`).Scan(&n)
	if n != 0 {
		t.Errorf("failed logins created %d session(s)", n)
	}
}

func TestMalformedLoginBodiesAreRejected(t *testing.T) {
	e := newAuthEnv(t)
	for name, body := range map[string]string{
		"not json": "email=owner@example.test", "empty": "", "missing password": `{"email":"owner@example.test"}`,
		"missing email": `{"password":"x"}`, "old identifier field": `{"identifier":"owner@example.test","password":"x"}`,
	} {
		resp := e.client.Do("POST", "/v1/auth/login", body)
		if resp.Status != http.StatusBadRequest {
			t.Errorf("%s: status %d %s", name, resp.Status, resp.Body)
		}
	}
	big := `{"email":"owner@example.test","password":"` + strings.Repeat("a", 50_000) + `"}`
	if resp := e.client.Do("POST", "/v1/auth/login", big); resp.Status != http.StatusRequestEntityTooLarge {
		t.Errorf("an oversized login body: %d", resp.Status)
	}
}

func TestFiveFailuresLockOnlyThatPairAndAnswer429WithRetryAfter(t *testing.T) {
	e := newAuthEnv(t)
	for i := 0; i < 5; i++ {
		if resp := login(t, e, "owner@example.test", "wrong wrong wrong"); resp.Status != 401 {
			t.Fatalf("attempt %d: %d", i+1, resp.Status)
		}
	}
	locked := login(t, e, "owner@example.test", ownerPassword) // even the right password is refused now
	if locked.Status != http.StatusTooManyRequests {
		t.Fatalf("a locked pair must get 429, got %d %s", locked.Status, locked.Body)
	}
	if retry := locked.Header.Get("Retry-After"); retry == "" || retry == "0" {
		t.Errorf("Retry-After = %q", retry)
	}
	// The same identifier from another address is not locked: the attacker cannot lock the owner out.
	other := *e.client
	other.RemoteAddr = "203.0.113.50:6000"
	resp := other.Do("POST", "/v1/auth/login", map[string]string{"email": "owner@example.test", "password": ownerPassword})
	if resp.Status != http.StatusOK {
		t.Errorf("the owner from another address must still sign in: %d %s", resp.Status, resp.Body)
	}
	// An identifier that does not exist is locked in exactly the same way.
	for i := 0; i < 5; i++ {
		login(t, e, "ghost@example.test", "wrong wrong wrong")
	}
	if g := login(t, e, "ghost@example.test", "wrong wrong wrong"); g.Status != http.StatusTooManyRequests {
		t.Errorf("an unknown identifier must be locked the same way, got %d", g.Status)
	}
	// The lock ends after 15 minutes.
	*e.clock = e.clock.Add(16 * time.Minute)
	if resp := login(t, e, "owner@example.test", ownerPassword); resp.Status != http.StatusOK {
		t.Errorf("after the lock the owner signs in again: %d %s", resp.Status, resp.Body)
	}
}

func TestASuccessfulLoginClearsThePairsFailures(t *testing.T) {
	e := newAuthEnv(t)
	for i := 0; i < 4; i++ {
		login(t, e, "owner@example.test", "wrong wrong wrong")
	}
	if resp := login(t, e, "owner@example.test", ownerPassword); resp.Status != 200 {
		t.Fatal(resp.Status)
	}
	for i := 0; i < 4; i++ {
		if resp := login(t, e, "owner@example.test", "wrong wrong wrong"); resp.Status != 401 {
			t.Fatalf("after a success the counter starts again, attempt %d: %d", i+1, resp.Status)
		}
	}
}

func TestLogoutEndsOnlyThisSessionAndLogoutAllEndsEveryOne(t *testing.T) {
	e := newAuthEnv(t)
	otherID := addUser(t, e.pool, "other@example.test", "", ownerPassword, false)
	_ = otherID
	token := func(email string) string {
		var out loginOut
		login(t, e, email, ownerPassword).JSON(t, &out)
		return out.AccessToken
	}
	a, b, other := token("owner@example.test"), token("OWNER@example.test"), token("other@example.test")

	if r := e.client.Do("POST", "/v1/auth/logout", nil, bearer(a)...); r.Status != http.StatusNoContent {
		t.Fatalf("logout: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("GET", "/v1/me", nil, bearer(a)...); r.Status != 401 {
		t.Errorf("the logged-out token must stop working at once: %d", r.Status)
	}
	if r := e.client.Do("GET", "/v1/me", nil, bearer(b)...); r.Status != 200 {
		t.Errorf("another session of the same user must survive a plain logout: %d", r.Status)
	}

	if r := e.client.Do("POST", "/v1/auth/logout-all", nil, bearer(b)...); r.Status != http.StatusNoContent {
		t.Fatalf("logout-all: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("GET", "/v1/me", nil, bearer(b)...); r.Status != 401 {
		t.Errorf("logout-all must end every session: %d", r.Status)
	}
	if r := e.client.Do("GET", "/v1/me", nil, bearer(other)...); r.Status != 200 {
		t.Errorf("another user's session must survive: %d", r.Status)
	}
}

func TestMeShowsTheUserAndTheirSignInMethods(t *testing.T) {
	e := newAuthEnv(t)
	addUser(t, e.pool, "plain@example.test", "", ownerPassword, false)
	var out loginOut
	login(t, e, "plain@example.test", ownerPassword).JSON(t, &out)
	resp := e.client.Do("GET", "/v1/me", nil, bearer(out.AccessToken)...)
	var me struct {
		User struct {
			ID, Email string
			Username  *string
		} `json:"user"`
		Methods []string `json:"methods"`
	}
	resp.JSON(t, &me)
	if resp.Status != 200 || me.User.Email != "plain@example.test" || me.User.Username != nil {
		t.Errorf("me: %d %s", resp.Status, resp.Body)
	}
	if len(me.Methods) != 1 || me.Methods[0] != "password" {
		t.Errorf("methods = %v", me.Methods)
	}
	raw, _ := json.Marshal(me)
	if strings.Contains(string(raw), "hash") || strings.Contains(string(resp.Body), "password_hash") {
		t.Error("the password hash must never be returned")
	}
}

func TestThereIsNoSignUpRoute(t *testing.T) {
	e := newAuthEnv(t)
	for _, path := range []string{"/v1/auth/register", "/v1/auth/signup", "/v1/auth/recover", "/v1/auth/confirm", "/v1/users"} {
		for _, method := range []string{"GET", "POST", "PUT"} {
			resp := e.client.DoUnchecked(method, path, `{"email":"x@example.test","password":"pw"}`)
			if resp.Status != 404 && resp.Status != 405 {
				t.Errorf("%s %s answered %d, want 404 or 405", method, path, resp.Status)
			}
		}
	}
}

func TestLoginRoutesRejectWithoutATokenWhereRequired(t *testing.T) {
	e := newAuthEnv(t)
	for _, tc := range [][2]string{{"POST", "/v1/auth/logout"}, {"POST", "/v1/auth/logout-all"}, {"GET", "/v1/me"}} {
		if r := e.client.Do(tc[0], tc[1], nil); r.Status != 401 {
			t.Errorf("%s %s without a token: %d", tc[0], tc[1], r.Status)
		}
	}
}

func TestParallelGuessesCannotBypassTheLock(t *testing.T) {
	e := newAuthEnv(t)
	const attempts = 60
	var wg sync.WaitGroup
	var unauthorized, limited, other int32
	start := make(chan struct{})
	for i := 0; i < attempts; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			resp := e.client.DoUnchecked("POST", "/v1/auth/login", map[string]string{"email": "owner@example.test", "password": "wrong wrong wrong"})
			switch resp.Status {
			case http.StatusUnauthorized:
				atomic.AddInt32(&unauthorized, 1)
			case http.StatusTooManyRequests:
				atomic.AddInt32(&limited, 1)
			default:
				atomic.AddInt32(&other, 1)
			}
		}()
	}
	close(start)
	wg.Wait()
	if unauthorized != 5 || limited != attempts-5 || other != 0 {
		t.Errorf("401=%d 429=%d other=%d, want exactly 5 guesses to be checked and %d refused", unauthorized, limited, other, attempts-5)
	}
}

func TestTwentyFailuresAcrossIdentifiersLockTheAddress(t *testing.T) {
	e := newAuthEnv(t)
	for i := 0; i < 20; i++ {
		login(t, e, fmt.Sprintf("guess%d@example.test", i), "wrong wrong wrong")
	}
	resp := login(t, e, "owner@example.test", ownerPassword)
	if resp.Status != http.StatusTooManyRequests {
		t.Errorf("the address must be locked for every identifier: %d", resp.Status)
	}
	other := *e.client
	other.RemoteAddr = "203.0.113.77:1000"
	if r := other.Do("POST", "/v1/auth/login", map[string]string{"email": "owner@example.test", "password": ownerPassword}); r.Status != 200 {
		t.Errorf("another address must be unaffected: %d", r.Status)
	}
}

func TestRetryAfterIsRoundedUpToWholeSeconds(t *testing.T) {
	e := newAuthEnv(t)
	for i := 0; i < 5; i++ {
		login(t, e, "owner@example.test", "wrong wrong wrong")
	}
	*e.clock = e.clock.Add(14*time.Minute + 30*time.Second) // 30 seconds of the lock remain
	resp := login(t, e, "owner@example.test", ownerPassword)
	if resp.Status != 429 || resp.Header.Get("Retry-After") != "30" {
		t.Errorf("status %d, Retry-After %q, want 30", resp.Status, resp.Header.Get("Retry-After"))
	}
	*e.clock = e.clock.Add(500 * time.Millisecond) // 29.5 seconds remain
	if r := login(t, e, "owner@example.test", ownerPassword); r.Header.Get("Retry-After") != "30" {
		t.Errorf("29.5 seconds must round up to 30, got %q", r.Header.Get("Retry-After"))
	}
}

func TestJunkRequestsAreNotCountedAsGuesses(t *testing.T) {
	e := newAuthEnv(t)
	for i := 0; i < 30; i++ {
		e.client.Do("POST", "/v1/auth/login", "not json at all")
		e.client.Do("POST", "/v1/auth/login", `{"email":"owner@example.test"}`)
	}
	if r := login(t, e, "owner@example.test", ownerPassword); r.Status != http.StatusOK {
		t.Errorf("junk requests must not lock anyone out: %d", r.Status)
	}
}

func TestADisabledUsersTokenStopsWorkingEverywhere(t *testing.T) {
	e := newAuthEnv(t)
	var out loginOut
	login(t, e, "owner@example.test", ownerPassword).JSON(t, &out)
	if _, err := e.pool.Exec(context.Background(), `UPDATE users SET disabled_at = now()`); err != nil {
		t.Fatal(err)
	}
	for _, tc := range [][2]string{{"GET", "/v1/me"}, {"POST", "/v1/auth/logout"}, {"POST", "/v1/auth/logout-all"}} {
		if r := e.client.Do(tc[0], tc[1], nil, bearer(out.AccessToken)...); r.Status != http.StatusUnauthorized {
			t.Errorf("%s %s with a disabled user's token: %d", tc[0], tc[1], r.Status)
		}
	}
}

func TestCredentialBearingResponsesAreNotCacheable(t *testing.T) {
	e := newAuthEnv(t)
	var out loginOut
	login(t, e, "owner@example.test", ownerPassword).JSON(t, &out)
	for name, resp := range map[string]apitest.Response{
		"login failure":   login(t, e, "owner@example.test", "wrong wrong wrong"),
		"login junk":      e.client.Do("POST", "/v1/auth/login", "junk"),
		"me":              e.client.Do("GET", "/v1/me", nil, bearer(out.AccessToken)...),
		"me unauthorized": e.client.Do("GET", "/v1/me", nil),
	} {
		if resp.Header.Get("Cache-Control") != "no-store" {
			t.Errorf("%s: Cache-Control = %q, want no-store", name, resp.Header.Get("Cache-Control"))
		}
	}
}

// syncBuffer is a bytes.Buffer safe for concurrent writers (the audit log).
type syncBuffer struct {
	mu  sync.Mutex
	buf strings.Builder
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// goneRecorder stands in for the live hub: it records the notes reported gone.
type goneRecorder struct {
	mu  sync.Mutex
	ids []string
}

func (g *goneRecorder) NoteGone(id string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.ids = append(g.ids, id)
}

func (g *goneRecorder) list() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]string(nil), g.ids...)
}

// newSessions builds the session store with a random signing key, the access-token verifier for
// the same key, and the session cache in front of the store (as cmd/api does).
func newSessions(t *testing.T, pool *pgxpool.Pool) (*auth.PGSessions, *auth.Tokens, *auth.AliveCache) {
	t.Helper()
	key := bytesOf(32)
	sessions, err := auth.NewPGSessions(pool, key, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	tokens, err := auth.NewTokens(key, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	return sessions, tokens, auth.NewAliveCache(sessions, auth.AliveCacheTTL)
}

// Sign-in takes an email only. A username, even with the right password, gets the same 401 as a
// wrong password, and both count toward the throttle (per pair and per address).
func TestLoginEmailOnly(t *testing.T) {
	e := newAuthEnv(t)
	ok := login(t, e, "owner@example.test", ownerPassword)
	if ok.Status != http.StatusOK {
		t.Fatalf("email sign-in: %d %s", ok.Status, ok.Body)
	}
	var out loginOut
	ok.JSON(t, &out)
	if strings.Count(out.AccessToken, ".") != 2 || !strings.HasPrefix(out.RefreshToken, "nr_") ||
		out.AccessExpiresAt == "" || out.RefreshExpiresAt == "" || out.User.Email != "owner@example.test" {
		t.Fatalf("the answer must carry both tokens and the user: %s", ok.Body)
	}
	if r := e.client.Do("GET", "/v1/me", nil, bearer(out.AccessToken)...); r.Status != 200 {
		t.Errorf("the access token must work: %d", r.Status)
	}
	if r := refresh(t, e, out.RefreshToken); r.Status != 200 {
		t.Errorf("the refresh token must work: %d %s", r.Status, r.Body)
	}

	wrong := login(t, e, "owner@example.test", "wrong wrong wrong")
	username := login(t, e, "boss", ownerPassword)
	if wrong.Status != http.StatusUnauthorized || username.Status != http.StatusUnauthorized {
		t.Fatalf("wrong password %d, username %d; both must be 401", wrong.Status, username.Status)
	}
	if errorShape(t, wrong) != "unauthenticated|Invalid credentials." || errorShape(t, username) != errorShape(t, wrong) {
		t.Errorf("a username must get the wrong-password answer: %s vs %s", username.Body, wrong.Body)
	}
	if strings.Contains(string(username.Body), "token") {
		t.Errorf("a username sign-in returned a token: %s", username.Body)
	}

	// Per pair: five username attempts lock that pair like five wrong passwords.
	t.Run("pair", func(t *testing.T) {
		e := newAuthEnv(t)
		for i := 0; i < 5; i++ {
			if r := login(t, e, "boss", ownerPassword); r.Status != http.StatusUnauthorized {
				t.Fatalf("username attempt %d: %d", i+1, r.Status)
			}
		}
		if r := login(t, e, "boss", ownerPassword); r.Status != http.StatusTooManyRequests || r.Header.Get("Retry-After") == "" {
			t.Errorf("the sixth username attempt must be throttled: %d", r.Status)
		}
	})
	// Per address: username attempts and wrong passwords add up to the address limit of 20.
	t.Run("address", func(t *testing.T) {
		e := newAuthEnv(t)
		for i := 0; i < 10; i++ {
			login(t, e, fmt.Sprintf("name%d", i), ownerPassword)
			login(t, e, fmt.Sprintf("guess%d@example.test", i), "wrong wrong wrong")
		}
		if r := login(t, e, "owner@example.test", ownerPassword); r.Status != http.StatusTooManyRequests {
			t.Errorf("20 failures of both kinds must lock the address: %d", r.Status)
		}
	})
}

func TestLoginAnswerNotCached(t *testing.T) {
	e := newAuthEnv(t)
	for i := 0; i < 5; i++ {
		login(t, e, "locked@example.test", "wrong wrong wrong")
	}
	for name, resp := range map[string]apitest.Response{
		"success":        login(t, e, "owner@example.test", ownerPassword),
		"wrong password": login(t, e, "owner@example.test", "wrong wrong wrong"),
		"username":       login(t, e, "boss", ownerPassword),
		"malformed":      e.client.Do("POST", "/v1/auth/login", "junk"),
		"throttled":      login(t, e, "locked@example.test", "wrong wrong wrong"),
	} {
		if resp.Header.Get("Cache-Control") != "no-store" {
			t.Errorf("%s (%d): Cache-Control = %q, want no-store", name, resp.Status, resp.Header.Get("Cache-Control"))
		}
	}
}

func TestRefreshEndpoint(t *testing.T) {
	e := newAuthEnv(t)
	p0 := signIn(t, e)
	e.advanceSessions(5 * time.Second)

	r1 := refresh(t, e, p0.RefreshToken)
	if r1.Status != http.StatusOK || r1.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("refresh: %d %s (Cache-Control %q)", r1.Status, r1.Body, r1.Header.Get("Cache-Control"))
	}
	var fields map[string]json.RawMessage
	r1.JSON(t, &fields)
	if _, hasUser := fields["user"]; hasUser || len(fields) != 4 {
		t.Errorf("the refresh answer is the token pair only: %s", r1.Body)
	}
	var p1 pairOut
	r1.JSON(t, &p1)
	if p1.RefreshToken == p0.RefreshToken || !strings.HasPrefix(p1.RefreshToken, "nr_") || p1.AccessToken == p0.AccessToken {
		t.Fatalf("refresh must rotate both tokens: %s", r1.Body)
	}
	for _, ts := range []string{p1.AccessExpiresAt, p1.RefreshExpiresAt} {
		if !strings.HasSuffix(ts, "Z") {
			t.Errorf("time %q is not UTC", ts)
		}
	}
	if r := e.client.Do("GET", "/v1/me", nil, bearer(p1.AccessToken)...); r.Status != 200 {
		t.Fatalf("the new access token must work: %d", r.Status)
	}

	// The same old token within 30 s (a lost answer) gets the same refresh token again.
	e.advanceSessions(10 * time.Second)
	again := refresh(t, e, p0.RefreshToken)
	var p1b pairOut
	again.JSON(t, &p1b)
	if again.Status != http.StatusOK || p1b.RefreshToken != p1.RefreshToken {
		t.Fatalf("a retry within the grace must answer the same refresh token: %d %s", again.Status, again.Body)
	}

	// After the grace, the old token is treated as stolen: 401 and the whole session ends.
	e.advanceSessions(21 * time.Second) // 31 s after the rotation
	reused := refresh(t, e, p0.RefreshToken)
	if reused.Status != http.StatusUnauthorized || errorShape(t, reused) != "unauthenticated|Sign in again." {
		t.Fatalf("reuse after the grace: %d %s, want 401", reused.Status, reused.Body)
	}
	if r := refresh(t, e, p1.RefreshToken); r.Status != http.StatusUnauthorized {
		t.Errorf("the newest refresh token must die with the session: %d", r.Status)
	}
	// The session's access token stops working too, without waiting for the cache (the
	// revocation is announced and the listener forgets the session).
	waitStatus(t, e, p1.AccessToken, http.StatusUnauthorized)

	// Garbage refresh tokens are 401, never 500; an access token is longer than any refresh token
	// (400, over the documented maxLength).
	for _, junk := range []string{"nr_" + strings.Repeat("A", 43), "ns_" + strings.Repeat("A", 43), "x"} {
		if r := refresh(t, e, junk); r.Status != http.StatusUnauthorized {
			t.Errorf("refresh with %.8s...: %d, want 401", junk, r.Status)
		}
	}
	if r := refresh(t, e, p1.AccessToken); r.Status != http.StatusBadRequest {
		t.Errorf("refresh with an access token: %d, want 400", r.Status)
	}
}

// waitStatus polls GET /v1/me with the token until it answers want, for at most 5 seconds (far
// less than the 30 s of the session cache).
func waitStatus(t *testing.T, e authEnv, token string, want int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		r := e.client.DoUnchecked("GET", "/v1/me", nil, bearer(token)...)
		if r.Status == want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("GET /v1/me still answers %d after 5 s, want %d", r.Status, want)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// A session token from before migration 0010 (opaque, "ns_" prefix) is refused everywhere, even if
// its row were somehow still alive.
func TestAuthnRefusesOldOpaqueTokenOfAMigratedSession(t *testing.T) {
	e := newAuthEnv(t)
	old := "ns_" + strings.Repeat("Q", 43)
	sum := sha256.Sum256([]byte(old))
	if _, err := e.pool.Exec(context.Background(),
		`INSERT INTO sessions (user_id, token_hash, expires_at)
		 SELECT id, $1, now() + interval '30 days' FROM users WHERE email = 'owner@example.test'`, sum[:]); err != nil {
		t.Fatal(err)
	}
	for _, tc := range [][2]string{{"GET", "/v1/me"}, {"POST", "/v1/auth/logout"}, {"POST", "/v1/auth/logout-all"}} {
		r := e.client.DoUnchecked(tc[0], tc[1], nil, bearer(old)...)
		if r.Status != http.StatusUnauthorized || errorShape(t, r) != "unauthenticated|Sign in again." {
			t.Errorf("%s %s with an old opaque token: %d %s", tc[0], tc[1], r.Status, r.Body)
		}
	}
	if r := refresh(t, e, old); r.Status != http.StatusUnauthorized {
		t.Errorf("an old opaque token is no refresh token: %d", r.Status)
	}
}

// Sign-out everywhere done by another process (the operator's reset-password, on its own database
// connection) ends this server's sessions at once: the revoke listener tells the session cache, so
// the next request is refused without waiting for the cache to expire.
func TestRevokedSessionRefusedAtOnce(t *testing.T) {
	pool := testdb.New(t)
	e := newAuthEnvOn(t, pool, time.Hour) // a long cache: only the listener can end a session early
	a, b := signIn(t, e), signIn(t, e)
	for _, p := range []loginOut{a, b} {
		if r := e.client.Do("GET", "/v1/me", nil, bearer(p.AccessToken)...); r.Status != 200 {
			t.Fatalf("me: %d", r.Status)
		}
	}
	// The cache answers: a revocation written without an announcement is not seen.
	if _, err := pool.Exec(context.Background(), `UPDATE sessions SET revoked_at = now() WHERE refresh_hash = $1`, hashOf(a.RefreshToken)); err != nil {
		t.Fatal(err)
	}
	if r := e.client.Do("GET", "/v1/me", nil, bearer(a.AccessToken)...); r.Status != 200 {
		t.Fatalf("the session check is expected to be cached: %d", r.Status)
	}

	other, err := pgxpool.New(context.Background(), pool.Config().ConnString())
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	env := &admin.Env{Pool: other, Audit: audit.New(io.Discard)}
	if err := admin.ResetPassword(context.Background(), env, "owner@example.test", "a brand new long password"); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, e, a.AccessToken, http.StatusUnauthorized)
	waitStatus(t, e, b.AccessToken, http.StatusUnauthorized)
	if r := refresh(t, e, b.RefreshToken); r.Status != http.StatusUnauthorized {
		t.Errorf("the refresh token must be dead too: %d", r.Status)
	}
	// One session ended by id from another process is seen at once as well.
	e2 := newAuthEnvOn(t, testdb.New(t), time.Hour)
	c := signIn(t, e2)
	if r := e2.client.Do("GET", "/v1/me", nil, bearer(c.AccessToken)...); r.Status != 200 {
		t.Fatalf("me: %d", r.Status)
	}
	var sid string
	if err := e2.pool.QueryRow(context.Background(), `SELECT id::text FROM sessions WHERE refresh_hash = $1`, hashOf(c.RefreshToken)).Scan(&sid); err != nil {
		t.Fatal(err)
	}
	elsewhere, err := auth.NewPGSessions(e2.pool, bytesOf(32), time.Now) // another process, another key: revoking needs no key
	if err != nil {
		t.Fatal(err)
	}
	if err := elsewhere.Revoke(context.Background(), sid); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, e2, c.AccessToken, http.StatusUnauthorized)
}

func hashOf(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func bytesOf(n int) []byte {
	b := make([]byte, n)
	_, _ = cryptorand.Read(b)
	return b
}

var rfc3339Shape = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}`)

// timesIn returns every string in a JSON value that looks like a timestamp, by path.
func timesIn(path string, v any, out map[string]string) {
	switch x := v.(type) {
	case map[string]any:
		for k, child := range x {
			timesIn(path+"."+k, child, out)
		}
	case []any:
		for i, child := range x {
			timesIn(fmt.Sprintf("%s[%d]", path, i), child, out)
		}
	case string:
		if rfc3339Shape.MatchString(x) {
			out[path] = x
		}
	}
}

// The time-zone test runs the server side in a child process (this test binary again), started
// with TZ=Asia/Ho_Chi_Minh, so no test ever writes the process-wide time.Local while other
// goroutines read it. These name the child's environment.
const (
	timesChildEnv   = "NOTE_TEST_TIMES_CHILD"        // "1" only in the child process
	timesChildDBEnv = "NOTE_TEST_TIMES_DATABASE_URL" // the parent's throwaway database
	timesChildZone  = "Asia/Ho_Chi_Minh"
	timesChildMark  = "times-child: local zone "
)

// TestMain applies TZ in the child before any test (and any goroutine) starts. On Linux and macOS
// the Go runtime already reads TZ at start-up, so this changes nothing there; Go on Windows reads
// the system zone and ignores TZ, so without it the child would not run in the zone under test.
func TestMain(m *testing.M) {
	if os.Getenv(timesChildEnv) == "1" {
		if loc, err := time.LoadLocation(os.Getenv("TZ")); err == nil {
			time.Local = loc
		}
	}
	os.Exit(m.Run())
}

// Every time the server sends is RFC 3339 in UTC ("Z") and is the stored instant, even with the
// server process in Asia/Ho_Chi_Minh and the database session in yet another zone. The parent
// prepares the database (its sessions run in America/Los_Angeles) and runs the checks in a child
// process with TZ=Asia/Ho_Chi_Minh; it fails when the child fails or did not really run.
func TestTimesAreUTC(t *testing.T) {
	if os.Getenv(timesChildEnv) == "1" {
		t.Skip("this is the child process")
	}
	pool := testdb.New(t)
	ctx := context.Background()
	var dbName string
	if err := pool.QueryRow(ctx, `SELECT quote_ident(current_database())`).Scan(&dbName); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `ALTER DATABASE `+dbName+` SET timezone = 'America/Los_Angeles'`); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestTimesAreUTCChild$", "-test.count=1", "-test.v")
	cmd.Env = append(os.Environ(), timesChildEnv+"=1", timesChildDBEnv+"="+pool.Config().ConnString(), "TZ="+timesChildZone)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("the child process failed (%v):\n%s", err, out)
	}
	if !strings.Contains(string(out), timesChildMark+timesChildZone) || !strings.Contains(string(out), "--- PASS: TestTimesAreUTCChild") {
		t.Fatalf("the child did not run the checks in %s:\n%s", timesChildZone, out)
	}
	for _, line := range strings.Split(string(out), "\n") {
		if strings.Contains(line, timesChildMark) || strings.Contains(line, "--- PASS: TestTimesAreUTCChild") {
			t.Logf("child: %s", strings.TrimSpace(line))
		}
	}
}

// TestTimesAreUTCChild is the server side of TestTimesAreUTC. It runs only in the child process.
func TestTimesAreUTCChild(t *testing.T) {
	if os.Getenv(timesChildEnv) != "1" {
		t.Skip("runs only as the child process of TestTimesAreUTC")
	}
	if time.Local.String() != timesChildZone || time.Now().Format("-07:00") != "+07:00" {
		t.Fatalf("the child runs in %q (offset %s), want %s", time.Local, time.Now().Format("-07:00"), timesChildZone)
	}
	t.Log(timesChildMark + time.Local.String())
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, os.Getenv(timesChildDBEnv))
	if err != nil {
		t.Fatal("cannot reach the parent's database")
	}
	t.Cleanup(pool.Close)
	var zone string
	if err := pool.QueryRow(ctx, `SHOW timezone`).Scan(&zone); err != nil || zone != "America/Los_Angeles" {
		t.Fatalf("database session zone = %q %v", zone, err)
	}
	e := newAuthEnvOn(t, pool, auth.AliveCacheTTL)

	all := map[string]string{}
	collect := func(name string, resp apitest.Response) map[string]any {
		t.Helper()
		var v map[string]any
		resp.JSON(t, &v)
		timesIn(name, v, all)
		return v
	}

	// Sign-in and refresh.
	signed := login(t, e, "owner@example.test", ownerPassword)
	collect("login", signed)
	var lp loginOut
	signed.JSON(t, &lp)
	var refreshExpires time.Time
	if err := pool.QueryRow(ctx, `SELECT refresh_expires_at FROM sessions WHERE refresh_hash = $1`, hashOf(lp.RefreshToken)).Scan(&refreshExpires); err != nil {
		t.Fatal(err)
	}
	equalInstant(t, "login.refresh_expires_at", lp.RefreshExpiresAt, refreshExpires)
	rr := refresh(t, e, lp.RefreshToken)
	collect("refresh", rr)
	var rp pairOut
	rr.JSON(t, &rp)
	if err := pool.QueryRow(ctx, `SELECT refresh_expires_at FROM sessions WHERE refresh_hash = $1`, hashOf(rp.RefreshToken)).Scan(&refreshExpires); err != nil {
		t.Fatal(err)
	}
	equalInstant(t, "refresh.refresh_expires_at", rp.RefreshExpiresAt, refreshExpires)
	hdr := bearer(rp.AccessToken)

	// Notes: create, change, list, the change feed, delete.
	const id = "c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3"
	created := e.client.Do("POST", "/v1/notes", map[string]any{"id": id, "title": "t"}, hdr...)
	collect("create", created)
	patched := e.client.Do("PATCH", "/v1/notes/"+id, map[string]any{"base_version": 1, "title": "t2"}, hdr...)
	note := collect("patch", patched)["note"].(map[string]any)
	var createdAt, updatedAt time.Time
	if err := pool.QueryRow(ctx, `SELECT created_at, updated_at FROM notes WHERE id = $1`, id).Scan(&createdAt, &updatedAt); err != nil {
		t.Fatal(err)
	}
	equalInstant(t, "patch.note.created_at", note["created_at"].(string), createdAt)
	equalInstant(t, "patch.note.updated_at", note["updated_at"].(string), updatedAt)
	list := collect("list", e.client.Do("GET", "/v1/notes", nil, hdr...))
	listed := list["items"].([]any)[0].(map[string]any)
	equalInstant(t, "list.updated_at", listed["updated_at"].(string), updatedAt)
	feed := collect("changes", e.client.Do("GET", "/v1/changes?cursor=0", nil, hdr...))
	fed := feed["changes"].([]any)
	last := fed[len(fed)-1].(map[string]any)["note"].(map[string]any)
	equalInstant(t, "changes.note.updated_at", last["updated_at"].(string), updatedAt)
	deleted := collect("delete", e.client.Do("DELETE", "/v1/notes/"+id, nil, hdr...))
	var deletedAt, purgeAfter time.Time
	if err := pool.QueryRow(ctx, `SELECT deleted_at, purge_after FROM notes WHERE id = $1`, id).Scan(&deletedAt, &purgeAfter); err != nil {
		t.Fatal(err)
	}
	dn := deleted["note"].(map[string]any)
	equalInstant(t, "delete.note.deleted_at", dn["deleted_at"].(string), deletedAt)
	equalInstant(t, "delete.note.purge_after", dn["purge_after"].(string), purgeAfter)
	// An edit to the deleted note makes a recovered copy and a notice.
	e.client.DoUnchecked("PATCH", "/v1/notes/"+id, map[string]any{"base_version": 1, "title": "late edit"}, hdr...)
	notices := collect("notices", e.client.Do("GET", "/v1/notices", nil, hdr...))
	items := notices["items"].([]any)
	if len(items) == 0 {
		t.Fatal("no notice was made")
	}
	var noticeAt time.Time
	if err := pool.QueryRow(ctx, `SELECT created_at FROM notices ORDER BY created_at DESC LIMIT 1`).Scan(&noticeAt); err != nil {
		t.Fatal(err)
	}
	equalInstant(t, "notices.created_at", items[0].(map[string]any)["created_at"].(string), noticeAt)

	if len(all) < 12 {
		t.Fatalf("only %d times were found in the answers: %v", len(all), all)
	}
	for path, ts := range all {
		if !strings.HasSuffix(ts, "Z") {
			t.Errorf("%s = %q is not UTC with a Z suffix", path, ts)
		}
		if _, err := time.Parse(time.RFC3339Nano, ts); err != nil {
			t.Errorf("%s = %q is not RFC 3339: %v", path, ts, err)
		}
	}
}

func equalInstant(t *testing.T, name, got string, stored time.Time) {
	t.Helper()
	if !strings.HasSuffix(got, "Z") {
		t.Errorf("%s = %q has no Z suffix", name, got)
	}
	parsed, err := time.Parse(time.RFC3339Nano, got)
	if err != nil {
		t.Errorf("%s = %q: %v", name, got, err)
		return
	}
	if !parsed.Equal(stored) {
		t.Errorf("%s = %s, the stored instant is %s", name, parsed.UTC().Format(time.RFC3339Nano), stored.UTC().Format(time.RFC3339Nano))
	}
}

// ---- change password ----

const newPassword = "a brand new long password"

func changePassword(e authEnv, token, current, next string) apitest.Response {
	return e.client.Do("POST", "/v1/auth/password",
		map[string]string{"current_password": current, "new_password": next}, bearer(token)...)
}

func meStatus(e authEnv, token string) int {
	return e.client.Do("GET", "/v1/me", nil, bearer(token)...).Status
}

func ownerHash(t *testing.T, e authEnv) string {
	t.Helper()
	var h string
	if err := e.pool.QueryRow(context.Background(), `SELECT password_hash FROM users WHERE email = 'owner@example.test'`).Scan(&h); err != nil {
		t.Fatal(err)
	}
	return h
}

func TestChangePasswordEndsOtherSessions(t *testing.T) {
	e := newAuthEnvOn(t, testdb.New(t), time.Hour) // a long cache: the change itself must make the others fail at once
	other := addUser(t, e.pool, "bystander@example.test", "", ownerPassword, false)
	_ = other
	a, b, c := signIn(t, e), signIn(t, e), signIn(t, e)
	var bystander loginOut
	login(t, e, "bystander@example.test", ownerPassword).JSON(t, &bystander)
	for name, tok := range map[string]string{"A": a.AccessToken, "B": b.AccessToken, "C": c.AccessToken, "bystander": bystander.AccessToken} {
		if s := meStatus(e, tok); s != 200 { // also fills the session cache
			t.Fatalf("device %s before the change: %d", name, s)
		}
	}

	resp := changePassword(e, a.AccessToken, ownerPassword, newPassword)
	if resp.Status != http.StatusOK {
		t.Fatalf("change password: %d %s", resp.Status, resp.Body)
	}
	if resp.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q", resp.Header.Get("Cache-Control"))
	}
	var fresh pairOut
	resp.JSON(t, &fresh)
	var raw map[string]any
	resp.JSON(t, &raw)
	if _, has := raw["user"]; has || len(raw) != 4 {
		t.Errorf("the answer is a bare TokenPair: %s", resp.Body)
	}
	for _, f := range []string{fresh.AccessExpiresAt, fresh.RefreshExpiresAt} {
		if !strings.HasSuffix(f, "Z") {
			t.Errorf("time %q is not UTC with Z", f)
		}
	}
	if fresh.RefreshToken == a.RefreshToken {
		t.Error("device A must get a rotated refresh token")
	}

	// Devices B and C are signed out at once: their tokens and their refresh tokens.
	for name, p := range map[string]loginOut{"B": b, "C": c} {
		if s := meStatus(e, p.AccessToken); s != http.StatusUnauthorized {
			t.Errorf("device %s after the change: %d, want 401", name, s)
		}
		if r := refresh(t, e, p.RefreshToken); r.Status != http.StatusUnauthorized {
			t.Errorf("device %s refresh token after the change: %d, want 401", name, r.Status)
		}
	}
	// Device A keeps working with the returned pair, and that pair rotates.
	if s := meStatus(e, fresh.AccessToken); s != 200 {
		t.Fatalf("device A with the new access token: %d", s)
	}
	r := refresh(t, e, fresh.RefreshToken)
	if r.Status != 200 {
		t.Fatalf("device A refreshes with the returned refresh token: %d %s", r.Status, r.Body)
	}
	var rotated pairOut
	r.JSON(t, &rotated)
	if s := meStatus(e, rotated.AccessToken); s != 200 {
		t.Errorf("device A after a refresh: %d", s)
	}
	// Another user's session is untouched.
	if s := meStatus(e, bystander.AccessToken); s != 200 {
		t.Errorf("another user's session must survive: %d", s)
	}

	// The old password no longer signs in; the new one does.
	if r := login(t, e, "owner@example.test", ownerPassword); r.Status != http.StatusUnauthorized {
		t.Errorf("the old password still signs in: %d", r.Status)
	}
	if r := login(t, e, "owner@example.test", newPassword); r.Status != http.StatusOK {
		t.Errorf("the new password must sign in: %d %s", r.Status, r.Body)
	}
	// Exactly this device's session and the new sign-in are alive for the owner.
	var alive int
	if err := e.pool.QueryRow(context.Background(),
		`SELECT count(*) FROM sessions s JOIN users u ON u.id = s.user_id
		 WHERE u.email = 'owner@example.test' AND s.revoked_at IS NULL`).Scan(&alive); err != nil || alive != 2 {
		t.Errorf("live sessions of the owner = %d (%v), want 2 (device A and the new sign-in)", alive, err)
	}

	// One audit line, with ids only.
	out := e.auditOut.String()
	if n := strings.Count(out, "password_changed"); n != 1 {
		t.Errorf("want one password_changed audit line, got %d: %s", n, out)
	}
	if strings.Contains(out, newPassword) || strings.Contains(out, ownerPassword) || strings.Contains(out, fresh.RefreshToken) {
		t.Error("the audit log holds a secret")
	}
}

func TestChangePasswordWrongCurrent(t *testing.T) {
	e := newAuthEnv(t)
	a, b := signIn(t, e), signIn(t, e)
	before := ownerHash(t, e)
	resp := changePassword(e, a.AccessToken, "not the password", newPassword)
	if resp.Status != http.StatusForbidden || !strings.HasPrefix(errorShape(t, resp), "current_password_wrong|") {
		t.Fatalf("a wrong current password must be 403 current_password_wrong (not 401): %d %s", resp.Status, resp.Body)
	}
	// 403 is not a lost session: the very same access token still works, and so does its refresh token.
	if s := meStatus(e, a.AccessToken); s != http.StatusOK {
		t.Fatalf("the session must stay valid after a wrong current password: %d", s)
	}
	if r := refresh(t, e, a.RefreshToken); r.Status != http.StatusOK {
		t.Fatalf("the refresh token must still work: %d", r.Status)
	}
	if strings.Contains(string(resp.Body), "token") {
		t.Error("a refused change returned a token")
	}
	if ownerHash(t, e) != before {
		t.Error("the password changed")
	}
	if meStatus(e, a.AccessToken) != 200 || meStatus(e, b.AccessToken) != 200 {
		t.Error("a refused change must not end any session")
	}
	if r := login(t, e, "owner@example.test", ownerPassword); r.Status != 200 {
		t.Errorf("the old password must still sign in: %d", r.Status)
	}

	// Wrong guesses count toward the sign-in throttle, keyed by user id and address: the fifth
	// locks this pair, and even the right password is then refused with 429 and Retry-After.
	for i := 1; i < 5; i++ { // one wrong guess is already counted
		if r := changePassword(e, a.AccessToken, "still not it", newPassword); r.Status != http.StatusForbidden {
			t.Fatalf("wrong guess %d: %d", i+1, r.Status)
		}
	}
	locked := changePassword(e, a.AccessToken, ownerPassword, newPassword)
	if locked.Status != http.StatusTooManyRequests {
		t.Fatalf("a locked pair must get 429: %d %s", locked.Status, locked.Body)
	}
	if retry := locked.Header.Get("Retry-After"); retry == "" || retry == "0" {
		t.Errorf("Retry-After = %q", retry)
	}
	if ownerHash(t, e) != before {
		t.Error("the password changed while locked")
	}
	// From another address the owner is not locked out, and the sign-in (identifier + address)
	// of the first address is a different key.
	other := *e.client
	other.RemoteAddr = "203.0.113.50:6000"
	if r := other.Do("POST", "/v1/auth/password", map[string]string{"current_password": ownerPassword, "new_password": newPassword}, bearer(a.AccessToken)...); r.Status != 200 {
		t.Errorf("the owner from another address: %d %s", r.Status, r.Body)
	}
}

func TestChangePasswordSuccessClearsTheFailures(t *testing.T) {
	e := newAuthEnv(t)
	a := signIn(t, e)
	for i := 0; i < 4; i++ {
		if r := changePassword(e, a.AccessToken, "wrong wrong wrong", newPassword); r.Status != 403 {
			t.Fatal(r.Status)
		}
	}
	r := changePassword(e, a.AccessToken, ownerPassword, newPassword)
	if r.Status != 200 {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
	var p pairOut
	r.JSON(t, &p)
	for i := 0; i < 4; i++ { // the counter started again
		if r := changePassword(e, p.AccessToken, "wrong wrong wrong", ownerPassword); r.Status != 403 {
			t.Fatalf("after a success, attempt %d: %d", i+1, r.Status)
		}
	}
}

func TestChangePasswordTooShort(t *testing.T) {
	e := newAuthEnv(t)
	a, b := signIn(t, e), signIn(t, e)
	before := ownerHash(t, e)
	for name, next := range map[string]string{
		"11 bytes":                     strings.Repeat("a", 11),
		"empty":                        "",
		"11 bytes with 2-byte letters": "ééééé" + "a", // 11 bytes: characters are not bytes
		"over 1024 bytes":              strings.Repeat("a", 1025),
		"over bcrypt's 72 bytes":       strings.Repeat("a", 73),
	} {
		resp := changePassword(e, a.AccessToken, ownerPassword, next)
		if resp.Status != http.StatusBadRequest || !strings.HasPrefix(errorShape(t, resp), "validation_failed|") {
			t.Errorf("%s: %d %s", name, resp.Status, resp.Body)
		}
	}
	for name, body := range map[string]string{
		"missing new":     `{"current_password":"x"}`,
		"missing current": `{"new_password":"a brand new long password"}`,
		"not json":        "new_password=abc",
	} {
		if r := e.client.Do("POST", "/v1/auth/password", body, bearer(a.AccessToken)...); r.Status != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, r.Status, r.Body)
		}
	}
	if ownerHash(t, e) != before || meStatus(e, b.AccessToken) != 200 {
		t.Error("a refused request must change nothing")
	}
	// A bad request is not a password guess: many of them never lock the pair.
	for i := 0; i < 8; i++ {
		changePassword(e, a.AccessToken, ownerPassword, "short")
	}
	// The boundary: exactly 12 bytes is accepted.
	if r := changePassword(e, a.AccessToken, ownerPassword, "twelve bytes"); r.Status != http.StatusOK {
		t.Errorf("12 bytes must be accepted: %d %s", r.Status, r.Body)
	}
}

func TestChangePasswordRequiresASession(t *testing.T) {
	e := newAuthEnv(t)
	body := map[string]string{"current_password": ownerPassword, "new_password": newPassword}
	if r := e.client.Do("POST", "/v1/auth/password", body); r.Status != http.StatusUnauthorized {
		t.Errorf("no token: %d", r.Status)
	}
	a := signIn(t, e)
	if r := e.client.Do("POST", "/v1/auth/logout", nil, bearer(a.AccessToken)...); r.Status != 204 {
		t.Fatal(r.Status)
	}
	if r := changePassword(e, a.AccessToken, ownerPassword, newPassword); r.Status != http.StatusUnauthorized {
		t.Errorf("an ended session: %d", r.Status)
	}
	if login(t, e, "owner@example.test", ownerPassword).Status != 200 {
		t.Error("nothing may have changed")
	}
}

func TestChangePasswordOneTransaction(t *testing.T) {
	e := newAuthEnv(t)
	faulty := func(n int) *apitest.Client {
		c := apitest.New(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			e.handler.ServeHTTP(w, r.WithContext(db.FailStatement(r.Context(), n)))
		}))
		c.RemoteAddr = e.client.RemoteAddr
		return c
	}
	before := ownerHash(t, e)
	// Fail the n-th statement of the transaction for n = 1, 2, 3, ...: the hash update, the end of
	// the other sessions, each announcement, the rotation of this session. Every failure leaves
	// everything as it was; the first n that is past the last statement succeeds.
	failures := 0
	for n := 1; n <= 20; n++ {
		// Two sessions to end, no leftovers from the last round: the statement count stays fixed.
		if _, err := e.pool.Exec(context.Background(), `DELETE FROM sessions`); err != nil {
			t.Fatal(err)
		}
		a, b := signIn(t, e), signIn(t, e)
		resp := faulty(n).Do("POST", "/v1/auth/password",
			map[string]string{"current_password": ownerPassword, "new_password": newPassword}, bearer(a.AccessToken)...)
		if resp.Status == http.StatusOK {
			if failures < 4 {
				t.Fatalf("only %d statements were faulted: the transaction is too small to hold hash, revoke and reissue", failures)
			}
			if ownerHash(t, e) == before || meStatus(e, b.AccessToken) != http.StatusUnauthorized {
				t.Fatal("the unfaulted change must take effect")
			}
			return
		}
		failures++
		if resp.Status != http.StatusInternalServerError {
			t.Fatalf("fault at statement %d: %d %s", n, resp.Status, resp.Body)
		}
		if strings.Contains(string(resp.Body), "injected") {
			t.Errorf("fault at statement %d leaked detail: %s", n, resp.Body)
		}
		if ownerHash(t, e) != before {
			t.Fatalf("fault at statement %d: the password changed", n)
		}
		if meStatus(e, b.AccessToken) != 200 || meStatus(e, a.AccessToken) != 200 {
			t.Fatalf("fault at statement %d: a session was ended", n)
		}
		// The failed rotation did not retire A's refresh token.
		if r := refresh(t, e, a.RefreshToken); r.Status != 200 {
			t.Fatalf("fault at statement %d: device A's refresh token no longer works: %d", n, r.Status)
		}
		if login(t, e, "owner@example.test", ownerPassword).Status != 200 {
			t.Fatalf("fault at statement %d: the old password no longer signs in", n)
		}
	}
	t.Fatal("the change never succeeded")
}

func TestChangePasswordConcurrentCallsOnlyOneWins(t *testing.T) {
	e := newAuthEnv(t)
	a := signIn(t, e)
	var wg sync.WaitGroup
	statuses := make([]int, 2)
	for i, next := range []string{"first new password!", "second new password"} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			statuses[i] = changePassword(e, a.AccessToken, ownerPassword, next).Status
		}()
	}
	wg.Wait()
	ok, refused := 0, 0
	for _, s := range statuses {
		switch s {
		case 200:
			ok++
		case 403:
			refused++
		default:
			t.Errorf("unexpected status %d", s)
		}
	}
	if ok != 1 || refused != 1 {
		t.Fatalf("with the same current password exactly one change may win (the other is 403): %v", statuses)
	}
}

// A sign-in that verified the OLD password must not survive the change: it creates its session only
// while the stored hash is still the one it verified. Driven without timing: the hook runs the
// change between the sign-in's lookup and its session insert.
func TestASignInThatReadTheOldHashGetsNoSessionAfterAPasswordChange(t *testing.T) {
	for name, change := range map[string]func(t *testing.T, e authEnv, a loginOut){
		"change password": func(t *testing.T, e authEnv, a loginOut) {
			if r := changePassword(e, a.AccessToken, ownerPassword, newPassword); r.Status != http.StatusOK {
				t.Errorf("change password: %d %s", r.Status, r.Body)
			}
		},
		"operator reset": func(t *testing.T, e authEnv, _ loginOut) {
			env := &admin.Env{Pool: e.pool, Audit: audit.New(io.Discard)}
			if err := admin.ResetPassword(context.Background(), env, "owner@example.test", newPassword); err != nil {
				t.Errorf("reset: %v", err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			e := newAuthEnv(t)
			a := signIn(t, e) // the owner's own device
			wrong := login(t, e, "owner@example.test", "not the password")
			e.signIn.after(func() { change(t, e, a) })
			thief := login(t, e, "owner@example.test", ownerPassword) // verified the old password, then lost the race
			if thief.Status != http.StatusUnauthorized {
				t.Fatalf("a sign-in that lost the race must be 401: %d %s", thief.Status, thief.Body)
			}
			if errorShape(t, thief) != errorShape(t, wrong) {
				t.Errorf("it must answer like a wrong password: %s vs %s", thief.Body, wrong.Body)
			}
			if strings.Contains(string(thief.Body), "token") {
				t.Error("the lost sign-in returned a token")
			}
			var live int
			if err := e.pool.QueryRow(context.Background(),
				`SELECT count(*) FROM sessions WHERE revoked_at IS NULL`).Scan(&live); err != nil {
				t.Fatal(err)
			}
			want := 0
			if name == "change password" {
				want = 1 // the device that changed the password
			}
			if live != want {
				t.Errorf("live sessions = %d, want %d", live, want)
			}
			// The new password signs in normally (the plain path still works).
			if r := login(t, e, "owner@example.test", newPassword); r.Status != http.StatusOK {
				t.Errorf("the new password must sign in: %d %s", r.Status, r.Body)
			}
		})
	}
}

// The lost sign-in counts toward the throttle like any 401 of the sign-in (its reservation stays).
func TestALostSignInRaceCountsLikeAWrongPassword(t *testing.T) {
	e := newAuthEnv(t)
	e.signIn.after(func() {
		if _, err := e.pool.Exec(context.Background(),
			`UPDATE users SET password_hash = $1`, bcryptHash(t, newPassword)); err != nil {
			t.Error(err)
		}
	})
	if r := login(t, e, "owner@example.test", ownerPassword); r.Status != http.StatusUnauthorized {
		t.Fatalf("the lost race: %d", r.Status)
	}
	for i := 0; i < 4; i++ {
		if r := login(t, e, "owner@example.test", "wrong wrong wrong"); r.Status != http.StatusUnauthorized {
			t.Fatalf("wrong guess %d: %d", i+1, r.Status)
		}
	}
	// 1 lost race + 4 wrong guesses = 5 failures: the pair is locked even for the right password.
	if r := login(t, e, "owner@example.test", newPassword); r.Status != http.StatusTooManyRequests {
		t.Errorf("the lost race must count toward the lock: %d", r.Status)
	}
}

func bcryptHash(t *testing.T, password string) string {
	t.Helper()
	h, err := bcrypt.GenerateFromPassword([]byte(password), testCost)
	if err != nil {
		t.Fatal(err)
	}
	return string(h)
}

func TestEraseAccountRemovesWhatThePersonMadeAndSignsThemOut(t *testing.T) {
	e := newAuthEnv(t)
	other := addUser(t, e.pool, "friend@example.test", "", ownerPassword, false)
	me := signIn(t, e)
	hdr := bearer(me.AccessToken)
	id := "9b0e6c1e-2f3a-4c55-8d0e-0b6f1f6a7a01"
	if r := e.client.Do("POST", "/v1/notes", map[string]any{"id": id, "title": "private diary", "tags": []string{"x"}}, hdr...); r.Status != http.StatusCreated {
		t.Fatalf("create: %d %s", r.Status, r.Body)
	}
	var ownerID string
	if err := e.pool.QueryRow(context.Background(), `SELECT id::text FROM users WHERE email = 'owner@example.test'`).Scan(&ownerID); err != nil {
		t.Fatal(err)
	}

	// wrong confirmation and wrong password change nothing
	if r := e.client.DoUnchecked("POST", "/v1/account/erase", map[string]any{"confirm_email": "nobody@example.test", "password": ownerPassword}, hdr...); r.Status != http.StatusBadRequest {
		t.Errorf("another email: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("POST", "/v1/account/erase", map[string]any{"confirm_email": "owner@example.test", "password": "not the password"}, hdr...); r.Status != http.StatusForbidden {
		t.Errorf("wrong password: %d %s", r.Status, r.Body)
	}
	if got := meStatus(e, me.AccessToken); got != 200 {
		t.Fatalf("still signed in after refusals: %d", got)
	}

	if r := e.client.Do("POST", "/v1/account/erase", map[string]any{"confirm_email": "OWNER@example.test", "password": ownerPassword}, hdr...); r.Status != http.StatusNoContent {
		t.Fatalf("erase: %d %s", r.Status, r.Body)
	}
	if got := meStatus(e, me.AccessToken); got != 401 {
		t.Errorf("the session must end: %d", got)
	}
	if r := login(t, e, "owner@example.test", ownerPassword); r.Status == http.StatusOK {
		t.Error("the erased account must not sign in again")
	}
	var title, email string
	var hash *string
	var disabled bool
	if err := e.pool.QueryRow(context.Background(), `SELECT title FROM notes WHERE id = $1::uuid`, id).Scan(&title); err != nil || title != "" {
		t.Errorf("note title must be gone: %q %v", title, err)
	}
	if err := e.pool.QueryRow(context.Background(),
		`SELECT email, password_hash, disabled_at IS NOT NULL FROM users WHERE id = $1::uuid`, ownerID).Scan(&email, &hash, &disabled); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(email, "owner") || hash != nil || !disabled {
		t.Errorf("the row must be a tombstone: %q %v %v", email, hash, disabled)
	}
	var left int
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM yjs_updates u JOIN notes n ON n.id = u.note_id WHERE n.owner_id = $1::uuid`, ownerID).Scan(&left); err != nil || left != 0 {
		t.Errorf("note content left: %d %v", left, err)
	}
	// someone else is untouched
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM users WHERE id = $1::uuid AND disabled_at IS NULL`, other).Scan(&left); err != nil || left != 1 {
		t.Errorf("another account must stay: %d %v", left, err)
	}
}
