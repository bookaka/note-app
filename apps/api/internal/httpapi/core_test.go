package httpapi

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	apidoc "note/api/api"
	"note/api/internal/account"
	"note/api/internal/ai"
	"note/api/internal/apitest"
	"note/api/internal/apperr"
	"note/api/internal/attachments"
	"note/api/internal/auth"
	"note/api/internal/bodysync"
	"note/api/internal/comments"
	"note/api/internal/diagnostics"
	"note/api/internal/folders"
	"note/api/internal/lifecycle"
	"note/api/internal/links"
	"note/api/internal/logx"
	"note/api/internal/notes"
	"note/api/internal/notices"
	"note/api/internal/oauth"
	"note/api/internal/permission"
	"note/api/internal/push"
	"note/api/internal/recall"
	"note/api/internal/recall/recalltest"
	"note/api/internal/shares"
	"note/api/internal/signup"
	"note/api/internal/teams"
	"note/api/internal/useritems"
	"note/api/internal/yjs"
)

// fakeStore is the session store for the core tests: session-1 of user-1 is alive. Every Alive
// call is counted; err, when set, is what Alive fails with.
type fakeStore struct {
	alive map[string]string // session id -> user id
	err   error
	calls *atomic.Int32
}

func newFakeStore() fakeStore {
	return fakeStore{alive: map[string]string{"session-1": "user-1"}, calls: &atomic.Int32{}}
}

func (f fakeStore) Alive(_ context.Context, sessionID string) (string, error) {
	f.calls.Add(1)
	if f.err != nil {
		return "", f.err
	}
	if id, ok := f.alive[sessionID]; ok {
		return id, nil
	}
	return "", apperr.ErrNoSession
}

func (fakeStore) Create(context.Context, string, string) (auth.Pair, error) {
	return auth.Pair{}, errors.New("stub")
}
func (fakeStore) CreateForPassword(context.Context, string, string, string) (auth.Pair, error) {
	return auth.Pair{}, errors.New("stub")
}
func (fakeStore) Refresh(context.Context, string) (auth.Pair, error) {
	return auth.Pair{}, auth.ErrNoSession
}
func (fakeStore) Revoke(context.Context, string) error    { return nil }
func (fakeStore) RevokeAll(context.Context, string) error { return nil }
func (fakeStore) RevokeOthersTx(context.Context, pgx.Tx, string, string) error {
	return nil
}
func (fakeStore) ReissueTx(context.Context, pgx.Tx, string) (auth.Pair, error) {
	return auth.Pair{}, errors.New("stub")
}

var testKey = []byte("core-test-signing-key-0123456789abcdef")

func testTokens(t *testing.T, key []byte, now func() time.Time) *auth.Tokens {
	t.Helper()
	tokens, err := auth.NewTokens(key, now)
	if err != nil {
		t.Fatal(err)
	}
	return tokens
}

func issue(t *testing.T, tokens *auth.Tokens, userID, sessionID string) string {
	t.Helper()
	token, _, err := tokens.Issue(userID, sessionID)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

type testEnv struct {
	router *Router
	engine http.Handler
	logs   *bytes.Buffer
	store  fakeStore
	good   string // a valid access token of session-1 (user-1)
}

func newEnv(t *testing.T, mutate func(*Deps)) testEnv {
	t.Helper()
	logs := &bytes.Buffer{}
	store := newFakeStore()
	tokens := testTokens(t, testKey, time.Now)
	deps := Deps{
		DB:            fakePinger{},
		Tokens:        tokens,
		Sessions:      auth.NewAliveCache(store, auth.AliveCacheTTL),
		Logger:        logx.New(logs, slog.LevelDebug),
		ServerVersion: "test",
	}
	// The sign-in routes are mounted with stand-ins; their behaviour is tested against a real
	// database in auth_integration_test.go.
	deps.Auth = &AuthDeps{
		Store:    store,
		Throttle: auth.NewThrottle(time.Now),
		Boss:     http.NotFoundHandler(),
		Limiter:  auth.NewLimiter(time.Now, 20, time.Minute),
		Google:   func(context.Context) (*auth.GoogleFlow, error) { return nil, auth.ErrGoogleNotConfigured },
	}
	deps.Notes = notes.New(nil, permission.New()) // never reached: the routes reject unauthenticated calls first
	deps.Folders = folders.New(nil, permission.New())
	deps.Body = bodysync.New(nil, permission.New(), yjs.New())
	deps.Live = stubLive{}
	deps.Lifecycle = lifecycle.New(nil, permission.New(), nil, nil, deps.Logger)
	deps.Notices = notices.New(nil)
	deps.Teams = teams.New(nil, permission.New(), nil)
	deps.Shares = shares.New(nil, permission.New(), nil)
	deps.Attachments = attachments.New(nil, permission.New(), nil, 0)
	deps.AI = ai.New(nil, permission.New(), yjs.New(), nil, ai.Caps{})
	deps.Recall = recall.NewSearcher(nil, &recalltest.Embedder{})
	deps.Comments = comments.New(nil, permission.New())
	deps.UserItems = useritems.New(nil)
	deps.Agents = noGrants{}
	deps.Push = &fakePush{}
	deps.Phones = push.NewPhones(nil, nil, nil)
	deps.Signup = signup.New(nil, nil, "", true, nil, nil)
	deps.Links = links.New(links.NewPGStore(nil), deps.Notes, deps.Body)
	deps.Diagnostics = diagnostics.New(nil)
	deps.Account = account.New(nil, nil, nil, nil)
	if mutate != nil {
		mutate(&deps)
	}
	router := NewRouter(deps)
	return testEnv{router: router, engine: router.Handler(), logs: logs, store: store, good: issue(t, tokens, "user-1", "session-1")}
}

// addProbe registers test-only routes: one needing sign-in and one that panics.
func (e testEnv) addProbe(t *testing.T) {
	t.Helper()
	e.router.Register(Spec{Method: "GET", Path: "/probe/private", Permission: Authenticated, Handler: func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"user": c.GetString(ctxUserID), "session": c.GetString(ctxSessionID)})
	}})
	e.router.Register(Spec{Method: "GET", Path: "/probe/panic", Permission: Public, Handler: func(c *gin.Context) {
		panic("boom: secret-panic-value token=abc123")
	}})
	e.router.Register(Spec{Method: "POST", Path: "/probe/echo", Permission: Public, Handler: func(c *gin.Context) {
		var v map[string]any
		if !BindJSON(c, &v) {
			return
		}
		c.JSON(http.StatusOK, v)
	}})
}

func TestEveryRouteIsRegisteredThroughTheHelper(t *testing.T) {
	env := newEnv(t, nil)
	if rogue := env.router.Unregistered(); len(rogue) != 0 {
		t.Fatalf("routes outside the helper: %v", rogue)
	}
	// A route added straight to Gin must be detected.
	env.router.Engine().GET("/sneaky", func(c *gin.Context) {})
	rogue := env.router.Unregistered()
	if len(rogue) != 1 || !strings.Contains(rogue[0], "/sneaky") {
		t.Fatalf("a route added without the helper was not detected: %v", rogue)
	}
}

func TestRegisteredRoutesMatchTheContract(t *testing.T) {
	env := newEnv(t, nil)
	doc, err := openapi3.NewLoader().LoadFromData(apidoc.OpenAPI)
	if err != nil {
		t.Fatal(err)
	}
	contract := map[string]bool{} // "METHOD /path" -> public
	for path, item := range doc.Paths.Map() {
		for method, op := range item.Operations() {
			contract[method+" "+path] = op.Security != nil && len(*op.Security) == 0
		}
	}
	registered := map[string]bool{}
	for _, r := range env.router.Registered() {
		if r.Permission == Socket {
			// The socket is described in live-protocol.md, not in the OpenAPI document.
			if !strings.Contains(string(apidoc.LiveProtocol), "`"+r.Path+"`") {
				t.Errorf("socket route %s is not documented in live-protocol.md", r.Path)
			}
			continue
		}
		key := r.Method + " " + toOpenAPIPath(r.Path)
		isPublic, ok := contract[key]
		if !ok {
			t.Errorf("%s is registered but not in the contract", key)
			continue
		}
		if isPublic != (r.Permission == Public) {
			t.Errorf("%s: contract says public=%v but the route declares %q", key, isPublic, r.Permission)
		}
		registered[key] = true
	}
	// Operations still to be built. This list shrinks as tasks land and must be empty at T32.
	for _, key := range pendingOperations {
		if _, ok := contract[key]; !ok {
			t.Errorf("pending operation %s is not in the contract", key)
		}
		if registered[key] {
			t.Errorf("%s is implemented: remove it from pendingOperations", key)
		}
		delete(contract, key)
	}
	for key := range contract {
		if !registered[key] {
			t.Errorf("%s is in the contract but neither implemented nor listed as pending", key)
		}
	}
}

func TestTokensInTheURLOrACookieAreNeverAccepted(t *testing.T) {
	env := newEnv(t, nil)
	env.addProbe(t)
	c := apitest.New(t, env.engine)
	good := c.DoUnchecked("GET", "/probe/private", nil, "Authorization", "Bearer "+env.good)
	if good.Status != 200 {
		t.Fatalf("a valid bearer token must work: %d %s", good.Status, good.Body)
	}
	for name, resp := range map[string]apitest.Response{
		"query":       c.DoUnchecked("GET", "/probe/private?token="+env.good+"&access_token="+env.good, nil),
		"cookie":      c.DoUnchecked("GET", "/probe/private", nil, "Cookie", "token="+env.good+"; session="+env.good),
		"no header":   c.DoUnchecked("GET", "/probe/private", nil),
		"wrong token": c.DoUnchecked("GET", "/probe/private", nil, "Authorization", "Bearer ns_bad"),
		"basic":       c.DoUnchecked("GET", "/probe/private", nil, "Authorization", "Basic "+env.good),
		"no prefix":   c.DoUnchecked("GET", "/probe/private", nil, "Authorization", env.good),
	} {
		if resp.Status != http.StatusUnauthorized {
			t.Errorf("%s: status %d, want 401", name, resp.Status)
		}
		if !strings.Contains(string(resp.Body), `"code":"unauthenticated"`) {
			t.Errorf("%s: body %s", name, resp.Body)
		}
	}
}

func TestCORSAllowListIsEmptyByDefault(t *testing.T) {
	env := newEnv(t, nil)
	c := apitest.New(t, env.engine)
	resp := c.DoUnchecked("OPTIONS", "/health", nil,
		"Origin", "https://app.example", "Access-Control-Request-Method", "GET")
	if resp.Status != http.StatusForbidden || resp.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("with no allow-list a preflight must be refused: %d %v", resp.Status, resp.Header)
	}
}

func TestCORSPreflightFromAListedOriginIsAccepted(t *testing.T) {
	env := newEnv(t, func(d *Deps) { d.CORSAllowedOrigins = []string{"https://app.example"} })
	c := apitest.New(t, env.engine)
	resp := c.DoUnchecked("OPTIONS", "/v1/notes", nil,
		"Origin", "https://app.example", "Access-Control-Request-Method", "POST",
		"Access-Control-Request-Headers", "authorization,idempotency-key,x-client-version")
	if resp.Status != http.StatusNoContent {
		t.Fatalf("listed origin: %d", resp.Status)
	}
	h := resp.Header
	if h.Get("Access-Control-Allow-Origin") != "https://app.example" {
		t.Errorf("allow-origin = %q", h.Get("Access-Control-Allow-Origin"))
	}
	for _, want := range []string{"Authorization", "Idempotency-Key", "X-Client-Version", "X-Client-Platform", "Content-Type"} {
		if !strings.Contains(h.Get("Access-Control-Allow-Headers"), want) {
			t.Errorf("allow-headers lacks %s: %q", want, h.Get("Access-Control-Allow-Headers"))
		}
	}
	// The web version syncs a person's items with PUT, and uploads attachments with it.
	for _, m := range []string{"GET", "POST", "PUT", "PATCH", "DELETE"} {
		if !strings.Contains(h.Get("Access-Control-Allow-Methods"), m) {
			t.Errorf("allow-methods lacks %s: %q", m, h.Get("Access-Control-Allow-Methods"))
		}
	}
	if h.Get("Access-Control-Allow-Credentials") != "" {
		t.Error("credentials must not be allowed: tokens travel in the Authorization header")
	}
	if !strings.Contains(h.Get("Vary"), "Origin") {
		t.Errorf("Vary must include Origin, got %q", h.Get("Vary"))
	}
	refused := c.DoUnchecked("OPTIONS", "/v1/notes", nil,
		"Origin", "https://evil.example", "Access-Control-Request-Method", "POST")
	if refused.Status != http.StatusForbidden || refused.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("an unlisted origin must be refused: %d %v", refused.Status, refused.Header)
	}
	// A normal request from a listed origin gets the header; from an unlisted one it does not.
	ok := c.Do("GET", "/health", nil, "Origin", "https://app.example")
	if ok.Header.Get("Access-Control-Allow-Origin") != "https://app.example" {
		t.Errorf("simple request from a listed origin: %v", ok.Header)
	}
	other := c.Do("GET", "/health", nil, "Origin", "https://evil.example")
	if other.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("simple request from an unlisted origin must not get CORS headers: %v", other.Header)
	}
}

func TestErrorsUseOneShapeAndNeverLeakPanics(t *testing.T) {
	env := newEnv(t, nil)
	env.addProbe(t)
	c := apitest.New(t, env.engine)

	panicked := c.DoUnchecked("GET", "/probe/panic", nil)
	if panicked.Status != 500 || !strings.Contains(string(panicked.Body), `"code":"internal"`) {
		t.Fatalf("panic answer: %d %s", panicked.Status, panicked.Body)
	}
	for _, leak := range []string{"secret-panic-value", "abc123", "goroutine", ".go:", "runtime"} {
		if strings.Contains(string(panicked.Body), leak) {
			t.Errorf("the error body leaked %q: %s", leak, panicked.Body)
		}
		if strings.Contains(env.logs.String(), leak) {
			t.Errorf("the log leaked %q:\n%s", leak, env.logs.String())
		}
	}
	var body struct {
		Error struct {
			Code      string `json:"code"`
			Message   string `json:"message"`
			RequestID string `json:"request_id"`
		} `json:"error"`
	}
	panicked.JSON(t, &body)
	if body.Error.RequestID == "" || panicked.Header.Get("X-Request-Id") != body.Error.RequestID {
		t.Errorf("request id missing or inconsistent: header %q body %q", panicked.Header.Get("X-Request-Id"), body.Error.RequestID)
	}

	for name, resp := range map[string]apitest.Response{
		"unknown route": c.DoUnchecked("GET", "/nope", nil),
		"wrong method":  c.DoUnchecked("DELETE", "/health", nil),
		"bad json":      c.DoUnchecked("POST", "/probe/echo", "{not json"),
	} {
		var b struct{ Error struct{ Code string } }
		resp.JSON(t, &b)
		if b.Error.Code == "" {
			t.Errorf("%s: no error code in %s", name, resp.Body)
		}
	}
	if r := c.DoUnchecked("GET", "/nope", nil); r.Status != 404 {
		t.Errorf("unknown route status %d", r.Status)
	}
	if r := c.DoUnchecked("DELETE", "/health", nil); r.Status != 405 {
		t.Errorf("wrong method status %d", r.Status)
	}
}

func TestIncomingRequestIDsAreNotTrusted(t *testing.T) {
	env := newEnv(t, nil)
	c := apitest.New(t, env.engine)
	resp := c.Do("GET", "/health", nil, "X-Request-Id", "evil\ninjected log line")
	if id := resp.Header.Get("X-Request-Id"); id == "" || strings.ContainsAny(id, "\n ") {
		t.Errorf("request id = %q", id)
	}
}

func TestBodyLimitAnswers413(t *testing.T) {
	env := newEnv(t, nil)
	env.addProbe(t)
	c := apitest.New(t, env.engine)
	big := `{"x":"` + strings.Repeat("a", 2<<20) + `"}`
	resp := c.DoUnchecked("POST", "/probe/echo", big)
	if resp.Status != http.StatusRequestEntityTooLarge || !strings.Contains(string(resp.Body), `"code":"payload_too_large"`) {
		t.Errorf("oversized body: %d %.120s", resp.Status, resp.Body)
	}
}

func TestMinimumClientVersion(t *testing.T) {
	env := newEnv(t, func(d *Deps) { d.MinAppVersion = "1.2.0" })
	env.addProbe(t)
	c := apitest.New(t, env.engine)
	cases := []struct {
		version string
		want    int
	}{
		{"", http.StatusUpgradeRequired}, {"1.1.9", http.StatusUpgradeRequired},
		{"0.9.9", http.StatusUpgradeRequired}, {"1.2.0", 200}, {"1.10.0", 200}, {"2.0.0", 200},
	}
	gate := env.router.VersionGate()
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(rec)
		ctx.Request = httptest.NewRequest("GET", "/v1/notes", nil)
		if tc.version != "" {
			ctx.Request.Header.Set("X-Client-Version", tc.version)
		}
		gate(ctx)
		status := 200
		if ctx.IsAborted() {
			status = rec.Code
		}
		if status != tc.want {
			t.Errorf("version %q: %d, want %d", tc.version, status, tc.want)
		}
		if tc.want == http.StatusUpgradeRequired && !strings.Contains(rec.Body.String(), `"min_version":"1.2.0"`) {
			t.Errorf("version %q: 426 body lacks min_version: %s", tc.version, rec.Body)
		}
	}
	// Exempt routes stay reachable for an old client.
	for _, path := range []string{"/health", "/version", "/openapi.yaml"} {
		if r := c.DoUnchecked("GET", path, nil, "X-Client-Version", "0.0.1"); r.Status == http.StatusUpgradeRequired {
			t.Errorf("%s must stay reachable for old clients", path)
		}
	}
	// An unparseable version is a validation error, not an upgrade.
	rec := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(rec)
	ctx.Request = httptest.NewRequest("GET", "/v1/notes", nil)
	ctx.Request.Header.Set("X-Client-Version", "banana")
	gate(ctx)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("unparseable version: %d", rec.Code)
	}
}

func TestNoMinimumMeansEveryVersionPasses(t *testing.T) {
	env := newEnv(t, nil)
	gate := env.router.VersionGate()
	for _, version := range []string{"", "0.0.1", "banana"} {
		rec := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(rec)
		ctx.Request = httptest.NewRequest("GET", "/v1/notes", nil)
		if version != "" {
			ctx.Request.Header.Set("X-Client-Version", version)
		}
		gate(ctx)
		if ctx.IsAborted() {
			t.Errorf("version %q rejected although no minimum is set", version)
		}
	}
}

func TestPaginationParameters(t *testing.T) {
	cases := []struct {
		query string
		limit int
		after string
		bad   bool
	}{
		{"", 50, "", false}, {"limit=10", 10, "", false}, {"limit=200", 200, "", false},
		{"limit=201", 0, "", true}, {"limit=0", 0, "", true}, {"limit=abc", 0, "", true},
		{"after=xyz", 50, "xyz", false}, {"after=" + strings.Repeat("a", 201), 0, "", true},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(rec)
		ctx.Request = httptest.NewRequest("GET", "/x?"+tc.query, nil)
		limit, after, err := ParsePage(ctx)
		if tc.bad {
			if err == nil {
				t.Errorf("%q: expected an error", tc.query)
			}
			continue
		}
		if err != nil || limit != tc.limit || after != tc.after {
			t.Errorf("%q: got %d %q %v, want %d %q", tc.query, limit, after, err, tc.limit, tc.after)
		}
	}
}

func TestTheRequestLogHasNoTokensQueriesOrBodies(t *testing.T) {
	env := newEnv(t, nil)
	env.addProbe(t)
	c := apitest.New(t, env.engine)
	c.DoUnchecked("GET", "/probe/private?code=oauth-code-123&token=query-token-456", nil,
		"Authorization", "Bearer "+env.good, "Cookie", "session=cookie-789")
	c.DoUnchecked("POST", "/probe/echo", `{"title":"private note title","password":"pw-000"}`)
	out := env.logs.String()
	for _, secret := range []string{env.good, strings.Split(env.good, ".")[2], "oauth-code-123", "query-token-456", "cookie-789", "private note title", "pw-000"} {
		if strings.Contains(out, secret) {
			t.Errorf("the log leaked %q:\n%s", secret, out)
		}
	}
	if !strings.Contains(out, "/probe/private") || !strings.Contains(out, `"status":200`) {
		t.Errorf("the request line should record the route and status:\n%s", out)
	}
}

func TestForwardedHeadersAreNotTrustedByDefault(t *testing.T) {
	env := newEnv(t, nil)
	var seen string
	env.router.Register(Spec{Method: "GET", Path: "/probe/ip", Permission: Public, Handler: func(c *gin.Context) {
		seen = c.ClientIP()
		c.Status(http.StatusNoContent)
	}})
	req := httptest.NewRequest("GET", "/probe/ip", nil)
	req.RemoteAddr = "203.0.113.9:4000"
	req.Header.Set("X-Forwarded-For", "198.51.100.77")
	env.engine.ServeHTTP(httptest.NewRecorder(), req)
	if seen != "203.0.113.9" {
		t.Errorf("client ip = %q, want the peer address", seen)
	}

	trusted := newEnv(t, func(d *Deps) { d.TrustedProxies = []string{"203.0.113.9"} })
	trusted.router.Register(Spec{Method: "GET", Path: "/probe/ip", Permission: Public, Handler: func(c *gin.Context) {
		seen = c.ClientIP()
		c.Status(http.StatusNoContent)
	}})
	trusted.engine.ServeHTTP(httptest.NewRecorder(), req)
	if seen != "198.51.100.77" {
		t.Errorf("behind a trusted proxy the forwarded address should be used, got %q", seen)
	}
}

// withStore puts the session check of env on top of store (still through the cache).
func withStore(store fakeStore) func(*Deps) {
	return func(d *Deps) {
		d.Sessions = auth.NewAliveCache(store, auth.AliveCacheTTL)
		d.Auth.Store = store
	}
}

func TestAuthnSetsTheUserAndTheSession(t *testing.T) {
	env := newEnv(t, nil)
	env.addProbe(t)
	c := apitest.New(t, env.engine)
	r := c.DoUnchecked("GET", "/probe/private", nil, "Authorization", "Bearer "+env.good)
	var out struct{ User, Session string }
	r.JSON(t, &out)
	if out.User != "user-1" || out.Session != "session-1" {
		t.Fatalf("the middleware must record the user and the session: %s", r.Body)
	}
	if r := c.DoUnchecked("GET", "/probe/private", nil, "Authorization", "bearer "+env.good); r.Status != 200 {
		t.Errorf("the scheme is case-insensitive: %d", r.Status)
	}
}

func TestAuthnRefusesOldOpaqueToken(t *testing.T) {
	env := newEnv(t, nil)
	env.addProbe(t)
	c := apitest.New(t, env.engine)
	for _, token := range []string{"ns_" + strings.Repeat("A", 43), "ns_good", "nr_" + strings.Repeat("B", 43)} {
		r := c.DoUnchecked("GET", "/probe/private", nil, "Authorization", "Bearer "+token)
		if r.Status != http.StatusUnauthorized || !strings.Contains(string(r.Body), `"code":"unauthenticated"`) {
			t.Errorf("%.6s...: %d %s, want 401", token, r.Status, r.Body)
		}
	}
	if n := env.store.calls.Load(); n != 0 {
		t.Errorf("a token that is not a valid access token must not reach the session store (%d lookups)", n)
	}
}

func TestAuthnRefusesForgedExpiredAndMismatchedTokens(t *testing.T) {
	env := newEnv(t, nil)
	env.addProbe(t)
	c := apitest.New(t, env.engine)
	otherKey := testTokens(t, []byte("another-signing-key-0123456789abcdef!"), time.Now)
	past := testTokens(t, testKey, func() time.Time { return time.Now().Add(-auth.AccessLifetime - time.Minute) })
	parts := strings.Split(env.good, ".")
	cases := map[string]string{
		"another key":       issue(t, otherKey, "user-1", "session-1"),
		"expired":           issue(t, past, "user-1", "session-1"),
		"other user":        issue(t, testTokens(t, testKey, time.Now), "user-2", "session-1"), // sid of user-1
		"ended session":     issue(t, testTokens(t, testKey, time.Now), "user-1", "session-9"),
		"tampered payload":  parts[0] + "." + parts[1] + "x." + parts[2],
		"no signature":      parts[0] + "." + parts[1] + ".",
		"oversized":         env.good + strings.Repeat("a", 2000),
		"two tokens":        env.good + " " + env.good,
		"refresh token":     "nr_" + strings.Repeat("c", 43),
		"empty after space": "",
	}
	for name, token := range cases {
		r := c.DoUnchecked("GET", "/probe/private", nil, "Authorization", "Bearer "+token)
		if r.Status != http.StatusUnauthorized {
			t.Errorf("%s: %d, want 401", name, r.Status)
		}
	}
}

func TestAuthnDatabaseFailureIs500(t *testing.T) {
	store := newFakeStore()
	store.err = errors.New("dial tcp postgres://u:hunter2@db: down")
	broken := newEnv(t, withStore(store))
	broken.addProbe(t)
	r := apitest.New(t, broken.engine).DoUnchecked("GET", "/probe/private", nil, "Authorization", "Bearer "+broken.good)
	if r.Status != http.StatusInternalServerError || !strings.Contains(string(r.Body), `"code":"internal"`) {
		t.Errorf("a database failure must be a 500, not a sign-out: %d %s", r.Status, r.Body)
	}
	if strings.Contains(broken.logs.String(), "hunter2") || strings.Contains(string(r.Body), "hunter2") {
		t.Error("the driver error leaked")
	}
	if !strings.Contains(broken.logs.String(), "session lookup failed") {
		t.Errorf("the failure should be logged (without detail): %s", broken.logs.String())
	}
	if strings.Contains(broken.logs.String(), broken.good) {
		t.Error("the token leaked into the log")
	}

	// The same token for a session the store does not know is a plain 401.
	unknown := newFakeStore()
	unknown.alive = map[string]string{}
	env := newEnv(t, withStore(unknown))
	env.addProbe(t)
	if r := apitest.New(t, env.engine).DoUnchecked("GET", "/probe/private", nil, "Authorization", "Bearer "+env.good); r.Status != 401 {
		t.Errorf("an ended session is 401, got %d", r.Status)
	}
}

func TestLogoutEndsTheRequestsOwnSession(t *testing.T) {
	store := &recordingStore{fakeStore: newFakeStore()}
	store.alive["session-2"] = "user-1"
	env := newEnv(t, func(d *Deps) {
		d.Sessions = auth.NewAliveCache(store, auth.AliveCacheTTL)
		d.Auth.Store = store
	})
	c := apitest.New(t, env.engine)
	if r := c.Do("POST", "/v1/auth/logout", nil, "Authorization", "Bearer "+env.good); r.Status != http.StatusNoContent {
		t.Fatalf("logout: %d %s", r.Status, r.Body)
	}
	if strings.Join(store.revoked, ",") != "session-1" {
		t.Errorf("logout revoked %v, want the request's session", store.revoked)
	}
	// The cache forgot the session at once: the next request asks the store, which says it ended.
	if r := c.DoUnchecked("GET", "/v1/me", nil, "Authorization", "Bearer "+env.good); r.Status != http.StatusUnauthorized {
		t.Errorf("after logout the token must stop working on this server at once: %d", r.Status)
	}
	if r := c.Do("POST", "/v1/auth/logout-all", nil, "Authorization", "Bearer "+issue(t, testTokens(t, testKey, time.Now), "user-1", "session-2")); r.Status != http.StatusNoContent {
		t.Fatalf("logout-all: %d %s", r.Status, r.Body)
	}
	if strings.Join(store.revokedUsers, ",") != "user-1" {
		t.Errorf("logout-all revoked %v, want the request's user", store.revokedUsers)
	}
}

// recordingStore ends sessions for real (in memory) and records what was revoked.
type recordingStore struct {
	fakeStore
	mu           sync.Mutex
	revoked      []string
	revokedUsers []string
}

func (s *recordingStore) Alive(ctx context.Context, sessionID string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.fakeStore.Alive(ctx, sessionID)
}

func (s *recordingStore) Revoke(_ context.Context, sessionID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.revoked = append(s.revoked, sessionID)
	delete(s.alive, sessionID)
	return nil
}

func (s *recordingStore) RevokeAll(_ context.Context, userID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.revokedUsers = append(s.revokedUsers, userID)
	for sid, uid := range s.alive {
		if uid == userID {
			delete(s.alive, sid)
		}
	}
	return nil
}

func TestRefreshIsThrottledPerAddress(t *testing.T) {
	now := time.Date(2026, 11, 15, 9, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	env := newEnv(t, func(d *Deps) { d.Auth.RefreshLimiter = auth.NewLimiter(clock, 30, time.Minute) })
	c := apitest.New(t, env.engine)
	c.RemoteAddr = "198.51.100.20:4000"
	body := map[string]string{"refresh_token": "nr_" + strings.Repeat("x", 43)}
	for i := 0; i < 30; i++ {
		if r := c.DoUnchecked("POST", "/v1/auth/refresh", body); r.Status != http.StatusUnauthorized {
			t.Fatalf("attempt %d: %d %s", i+1, r.Status, r.Body)
		}
	}
	r := c.DoUnchecked("POST", "/v1/auth/refresh", body)
	if r.Status != http.StatusTooManyRequests || r.Header.Get("Retry-After") != "60" {
		t.Fatalf("the 31st refresh in a minute: %d, Retry-After %q", r.Status, r.Header.Get("Retry-After"))
	}
	if r.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q", r.Header.Get("Cache-Control"))
	}
	other := *c
	other.RemoteAddr = "203.0.113.20:4000"
	if r := other.DoUnchecked("POST", "/v1/auth/refresh", body); r.Status != http.StatusUnauthorized {
		t.Errorf("another address is not limited: %d", r.Status)
	}
	now = now.Add(time.Minute)
	if r := c.DoUnchecked("POST", "/v1/auth/refresh", body); r.Status != http.StatusUnauthorized {
		t.Errorf("a new minute allows refreshes again: %d", r.Status)
	}
}

func TestRefreshRefusesMalformedBodies(t *testing.T) {
	env := newEnv(t, nil)
	c := apitest.New(t, env.engine)
	for name, body := range map[string]string{
		"not json": "refresh_token=nr_x", "empty": "", "missing token": `{}`, "empty token": `{"refresh_token":""}`,
		"not a string": `{"refresh_token":5}`, "oversized": `{"refresh_token":"nr_` + strings.Repeat("a", 300) + `"}`,
	} {
		if r := c.DoUnchecked("POST", "/v1/auth/refresh", body); r.Status != http.StatusBadRequest {
			t.Errorf("%s: %d %s, want 400", name, r.Status, r.Body)
		}
	}
	if r := c.DoUnchecked("POST", "/v1/auth/refresh", `{"refresh_token":"`+strings.Repeat("a", 20<<10)+`"}`); r.Status != http.StatusRequestEntityTooLarge {
		t.Errorf("a huge body: %d, want 413", r.Status)
	}
	if r := c.DoUnchecked("POST", "/v1/auth/refresh", `{"refresh_token":"ns_old"}`); r.Status != http.StatusUnauthorized {
		t.Errorf("an unknown token is 401: %d", r.Status)
	}
}

func TestA401CarriesWWWAuthenticate(t *testing.T) {
	env := newEnv(t, nil)
	env.addProbe(t)
	r := apitest.New(t, env.engine).DoUnchecked("GET", "/probe/private", nil)
	if r.Header.Get("WWW-Authenticate") != "Bearer" {
		t.Errorf("WWW-Authenticate = %q", r.Header.Get("WWW-Authenticate"))
	}
}

func TestAPanicStillProducesARequestLogLine(t *testing.T) {
	env := newEnv(t, nil)
	env.addProbe(t)
	apitest.New(t, env.engine).DoUnchecked("GET", "/probe/panic", nil)
	if !strings.Contains(env.logs.String(), `"msg":"request"`) || !strings.Contains(env.logs.String(), `"status":500`) {
		t.Errorf("a panicking request must still be logged with status 500:\n%s", env.logs.String())
	}
}

func TestAPanicAfterTheResponseStartedDoesNotAppendAnError(t *testing.T) {
	env := newEnv(t, nil)
	env.router.Register(Spec{Method: "GET", Path: "/probe/late", Permission: Public, Handler: func(c *gin.Context) {
		c.String(http.StatusOK, "partial")
		c.Writer.Flush()
		panic("late")
	}})
	r := apitest.New(t, env.engine).DoUnchecked("GET", "/probe/late", nil)
	if strings.Contains(string(r.Body), "internal") || string(r.Body) != "partial" {
		t.Errorf("body = %q: an error must not be appended to a response that already started", r.Body)
	}
}

func TestRateLimitedErrorsAlwaysCarryRetryAfter(t *testing.T) {
	env := newEnv(t, nil)
	env.router.Register(Spec{Method: "GET", Path: "/probe/limited", Permission: Public, Handler: func(c *gin.Context) {
		Fail(c, ErrRateLimited(0))
	}})
	r := apitest.New(t, env.engine).DoUnchecked("GET", "/probe/limited", nil)
	if r.Status != 429 || r.Header.Get("Retry-After") != "1" {
		t.Errorf("status %d, Retry-After %q (a floor of 1 second is required)", r.Status, r.Header.Get("Retry-After"))
	}
}

func TestVersionGateThroughTheEngineAndPathTricks(t *testing.T) {
	env := newEnv(t, func(d *Deps) { d.MinAppVersion = "1.2.0" })
	env.router.Register(Spec{Method: "GET", Path: "/v1/ping", Permission: Public, Handler: func(c *gin.Context) { c.Status(http.StatusNoContent) }})
	c := apitest.New(t, env.engine)
	if r := c.DoUnchecked("GET", "/v1/ping", nil, "X-Client-Version", "1.0.0"); r.Status != http.StatusUpgradeRequired {
		t.Errorf("an old client on /v1 must get 426, got %d", r.Status)
	}
	// The browser callback is opened by a browser that cannot send client headers: it is exempt from
	// the version gate (here Google is not configured, so it answers 404, but never 426).
	if r := c.DoUnchecked("GET", "/v1/auth/google/callback", nil); r.Status == http.StatusUpgradeRequired {
		t.Errorf("the browser callback must be exempt from the minimum version, got %d", r.Status)
	}
	for _, path := range []string{"//v1/ping", "/V1/ping", "/v1/ping/", "/v1/auth/google/callback/", "/v1/../v1/ping"} {
		r := c.DoUnchecked("GET", path, nil)
		if r.Status == http.StatusNoContent {
			t.Errorf("%s reached a handler without passing the gate", path)
		}
	}
	for _, path := range []string{"/health", "/version", "/openapi.yaml"} {
		if r := c.DoUnchecked("GET", path, nil, "X-Client-Version", "0.0.1"); r.Status != http.StatusOK {
			t.Errorf("%s must stay reachable for old clients, got %d", path, r.Status)
		}
	}
}

func TestCORSEdgeCases(t *testing.T) {
	env := newEnv(t, func(d *Deps) { d.CORSAllowedOrigins = []string{"https://app.example"} })
	c := apitest.New(t, env.engine)
	for _, origin := range []string{"null", "*", "https://app.example/", "HTTPS://APP.EXAMPLE", "https://app.example.evil.test"} {
		r := c.DoUnchecked("OPTIONS", "/v1/notes", nil, "Origin", origin, "Access-Control-Request-Method", "GET")
		if r.Status != http.StatusForbidden {
			t.Errorf("origin %q must be refused, got %d", origin, r.Status)
		}
	}
	other := c.Do("GET", "/health", nil, "Origin", "https://evil.example")
	if !strings.Contains(other.Header.Get("Vary"), "Origin") {
		t.Errorf("responses must Vary on Origin whenever an allow-list exists, got %q", other.Header.Get("Vary"))
	}
}

func TestMethodNotAllowedListsAllowedMethods(t *testing.T) {
	env := newEnv(t, nil)
	r := apitest.New(t, env.engine).DoUnchecked("DELETE", "/health", nil)
	if r.Status != 405 || !strings.Contains(r.Header.Get("Allow"), "GET") {
		t.Errorf("405 must carry Allow: %d %v", r.Status, r.Header)
	}
}

// AR3.AC4: every route that is not public rejects a request without a token. The test walks the
// registered routes, so a route added later is covered automatically.
func TestEveryNonPublicRouteRejectsARequestWithoutAToken(t *testing.T) {
	env := newEnv(t, nil)
	c := apitest.New(t, env.engine)
	checked := 0
	for _, r := range env.router.Registered() {
		if r.Permission == Public || r.Permission == Socket {
			continue // the socket authenticates in its first frame (internal/live tests)
		}
		path := ginParam.ReplaceAllString(r.Path, "3f2b1c1e-0d7a-4c63-9d57-0f6b2f1a9e11")
		for name, headers := range map[string][]string{
			"no header":    nil,
			"bad token":    {"Authorization", "Bearer ns_bad"},
			"wrong scheme": {"Authorization", "Basic " + env.good},
		} {
			resp := c.DoUnchecked(r.Method, path, "{}", headers...)
			if resp.Status != http.StatusUnauthorized {
				t.Errorf("%s %s (%s): status %d, want 401", r.Method, path, name, resp.Status)
			}
		}
		checked++
	}
	if checked < 3 {
		t.Errorf("only %d non-public routes were checked; the sign-in routes should be among them", checked)
	}
}

func TestInvalidTrustedProxiesStopTheRouterInsteadOfTrustingEveryone(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Error("an invalid trusted proxy list must not be accepted silently")
		}
	}()
	newEnv(t, func(d *Deps) { d.TrustedProxies = []string{"not-an-address"} })
}

type stubLive struct{}

func (stubLive) Serve(w http.ResponseWriter, _ *http.Request, _ string) {
	w.WriteHeader(http.StatusUpgradeRequired)
}

// A route on one note or one folder declares a class of that resource (what the permission module
// checks before any data is touched), and no other route declares one.
func TestPerResourceRoutesDeclareTheirResourceClass(t *testing.T) {
	env := newEnv(t, nil)
	noteClasses := map[Permission]bool{NoteRead: true, NoteWrite: true, NoteOwnerOnly: true}
	folderClasses := map[Permission]bool{FolderRead: true, FolderWrite: true, FolderOwnerOnly: true}
	notesSeen, foldersSeen := 0, 0
	for _, r := range env.router.Registered() {
		name := r.Method + " " + r.Path
		switch {
		case strings.HasPrefix(r.Path, "/v1/folders/:id"):
			foldersSeen++
			if !folderClasses[r.Permission] {
				t.Errorf("%s declares %q, want a folder class", name, r.Permission)
			}
		case strings.HasPrefix(r.Path, "/v1/notes/:id"):
			notesSeen++
			if !noteClasses[r.Permission] {
				t.Errorf("%s declares %q, want a note class", name, r.Permission)
			}
		case noteClasses[r.Permission] || folderClasses[r.Permission]:
			t.Errorf("%s declares %q but names no single note or folder", name, r.Permission)
		}
	}
	if notesSeen == 0 || foldersSeen == 0 {
		t.Errorf("per-resource routes seen: %d note, %d folder", notesSeen, foldersSeen)
	}
}

// noGrants is the connected-apps stand-in of the router tests: nobody has allowed an agent.
type noGrants struct{}

func (noGrants) Grants(context.Context, string) ([]oauth.Grant, error) { return nil, nil }
func (noGrants) Revoke(context.Context, string, string) error          { return oauth.ErrNotFound }
