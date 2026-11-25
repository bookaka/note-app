package oauth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"note/api/internal/audit"
	"note/api/internal/auth"
)

const (
	base     = "https://notes.example.test"
	resource = base + "/mcp"
)

type fakeAccounts struct{ users map[string]*auth.User }

func (f fakeAccounts) FindByEmail(_ context.Context, email string) (*auth.User, error) {
	if u, ok := f.users[strings.ToLower(email)]; ok {
		return u, nil
	}
	return nil, auth.ErrUserNotFound
}
func (f fakeAccounts) FindByID(_ context.Context, id string) (*auth.User, error) {
	for _, u := range f.users {
		if u.ID == id {
			return u, nil
		}
	}
	return nil, auth.ErrUserNotFound
}

type env struct {
	t     *testing.T
	srv   *Server
	h     http.Handler
	now   time.Time
	store *MemStore
}

func newEnv(t *testing.T) *env {
	t.Helper()
	hash, err := auth.HashPassword("correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, now: time.Date(2026, 11, 25, 12, 0, 0, 0, time.UTC), store: NewMemStore()}
	accounts := fakeAccounts{users: map[string]*auth.User{"an@example.test": {ID: "11111111-1111-1111-1111-111111111111", Email: "an@example.test", PasswordHash: hash}}}
	srv, err := New(Config{BaseURL: base, Resource: resource, Secret: []byte(strings.Repeat("k", 32))},
		e.store, accounts, auth.NewThrottle(func() time.Time { return e.now }), audit.New(io.Discard),
		slog.New(slog.NewTextHandler(io.Discard, nil)), func() time.Time { return e.now })
	if err != nil {
		t.Fatal(err)
	}
	e.srv, e.h = srv, srv.Handler()
	return e
}

func (e *env) do(method, path string, form url.Values, hdr map[string]string) *httptest.ResponseRecorder {
	var body io.Reader
	if form != nil {
		body = strings.NewReader(form.Encode())
	}
	r := httptest.NewRequest(method, path, body)
	r.RemoteAddr = "203.0.113.5:1234"
	if form != nil {
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	e.h.ServeHTTP(w, r)
	return w
}

func (e *env) register(redirects ...string) string {
	e.t.Helper()
	b, _ := json.Marshal(map[string]any{"client_name": "Claude", "redirect_uris": redirects})
	r := httptest.NewRequest("POST", "/oauth/register", strings.NewReader(string(b)))
	r.RemoteAddr = "203.0.113.9:1"
	w := httptest.NewRecorder()
	e.h.ServeHTTP(w, r)
	if w.Code != 201 {
		e.t.Fatalf("register: %d %s", w.Code, w.Body)
	}
	var out struct {
		ClientID string `json:"client_id"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return out.ClientID
}

func challengeOf(verifier string) string {
	s := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(s[:])
}

var verifier = strings.Repeat("v", 50)

func (e *env) authorizeURL(client, redirect string, extra url.Values) string {
	q := url.Values{"response_type": {"code"}, "client_id": {client}, "redirect_uri": {redirect}, "state": {"st"},
		"code_challenge": {challengeOf(verifier)}, "code_challenge_method": {"S256"}, "scope": {"notes:read notes:write openid"}}
	for k, v := range extra {
		q[k] = v
	}
	return "/oauth/authorize?" + q.Encode()
}

func hidden(t *testing.T, body string) string {
	t.Helper()
	i := strings.Index(body, `name="request" value="`)
	if i < 0 {
		t.Fatalf("no request field in the page: %s", body)
	}
	rest := body[i+len(`name="request" value="`):]
	return rest[:strings.Index(rest, `"`)]
}

// signIn runs authorize and login and returns the request secret of the consent page.
func (e *env) signIn(client, redirect string) string {
	e.t.Helper()
	w := e.do("GET", e.authorizeURL(client, redirect, nil), nil, nil)
	if w.Code != 200 {
		e.t.Fatalf("authorize: %d %s", w.Code, w.Body)
	}
	if !strings.Contains(w.Body.String(), "<b>claude.example.test</b>") {
		e.t.Fatalf("the page does not say where the person is sent back to: %s", w.Body)
	}
	req := hidden(e.t, w.Body.String())
	w = e.do("POST", "/oauth/authorize/login", url.Values{"request": {req}, "email": {"an@example.test"}, "password": {"correct horse battery"}}, nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "/oauth/authorize/consent") {
		e.t.Fatalf("login: %d %s", w.Code, w.Body)
	}
	return req
}

func (e *env) allow(req string, scopes ...string) *url.URL {
	e.t.Helper()
	w := e.do("POST", "/oauth/authorize/consent", url.Values{"request": {req}, "decision": {"allow"}, "scope": scopes}, nil)
	if w.Code != 303 {
		e.t.Fatalf("consent: %d %s", w.Code, w.Body)
	}
	u, _ := url.Parse(w.Header().Get("Location"))
	return u
}

func (e *env) exchange(client, redirect, code, ver string) *httptest.ResponseRecorder {
	return e.do("POST", "/oauth/token", url.Values{"grant_type": {"authorization_code"}, "code": {code}, "client_id": {client},
		"redirect_uri": {redirect}, "code_verifier": {ver}}, nil)
}

func parseTokens(t *testing.T, w *httptest.ResponseRecorder) tokenResponse {
	t.Helper()
	if w.Code != 200 {
		t.Fatalf("token: %d %s", w.Code, w.Body)
	}
	var out tokenResponse
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestFullFlowGivesATokenTheMCPEndpointAccepts(t *testing.T) {
	e := newEnv(t)
	redirect := "https://claude.example.test/cb"
	client := e.register(redirect)
	req := e.signIn(client, redirect)
	loc := e.allow(req, "notes:read", "notes:write", "openid")
	if loc.Query().Get("state") != "st" || loc.Query().Get("iss") != base || loc.Query().Get("code") == "" {
		t.Fatalf("redirect: %v", loc)
	}
	tok := parseTokens(t, e.exchange(client, redirect, loc.Query().Get("code"), verifier))
	if tok.TokenType != "Bearer" || tok.RefreshToken == "" || tok.IDToken == "" || tok.Scope != "notes:read notes:write openid" {
		t.Fatalf("response: %+v", tok)
	}
	p, err := e.srv.Verify(context.Background(), tok.AccessToken)
	if err != nil || p.UserID != "11111111-1111-1111-1111-111111111111" || !p.Has(ScopeNotesWrite) || p.Has(ScopeTasksRead) {
		t.Fatalf("principal: %+v %v", p, err)
	}
	// the userinfo endpoint answers for openid
	w := e.do("GET", "/oauth/userinfo", nil, map[string]string{"Authorization": "Bearer " + tok.AccessToken})
	if w.Code != 200 || !strings.Contains(w.Body.String(), p.UserID) || strings.Contains(w.Body.String(), "@") {
		t.Fatalf("userinfo: %d %s", w.Code, w.Body)
	}
}

func TestACodeWorksOnceAndOnlyWithTheRightVerifier(t *testing.T) {
	e := newEnv(t)
	redirect := "https://claude.example.test/cb"
	client := e.register(redirect)
	code := e.allow(e.signIn(client, redirect), "notes:read").Query().Get("code")
	if w := e.exchange(client, redirect, code, strings.Repeat("x", 50)); w.Code != 400 {
		t.Fatalf("wrong verifier: %d", w.Code)
	}
	// the failed try used the code up
	if w := e.exchange(client, redirect, code, verifier); w.Code != 400 {
		t.Fatalf("the code should be gone after one try: %d", w.Code)
	}
	code = e.allow(e.signIn(client, redirect), "notes:read").Query().Get("code")
	parseTokens(t, e.exchange(client, redirect, code, verifier))
	if w := e.exchange(client, redirect, code, verifier); w.Code != 400 {
		t.Fatalf("second use: %d", w.Code)
	}
}

func TestCodeIsBoundToClientAndRedirect(t *testing.T) {
	e := newEnv(t)
	redirect := "https://claude.example.test/cb"
	client, other := e.register(redirect), e.register("https://evil.example.test/cb")
	code := e.allow(e.signIn(client, redirect), "notes:read").Query().Get("code")
	if w := e.exchange(other, redirect, code, verifier); w.Code != 400 {
		t.Fatalf("another client: %d", w.Code)
	}
	code = e.allow(e.signIn(client, redirect), "notes:read").Query().Get("code")
	if w := e.exchange(client, "https://claude.example.test/other", code, verifier); w.Code != 400 {
		t.Fatalf("another redirect: %d", w.Code)
	}
	code = e.allow(e.signIn(client, redirect), "notes:read").Query().Get("code")
	e.now = e.now.Add(2 * time.Minute)
	if w := e.exchange(client, redirect, code, verifier); w.Code != 400 {
		t.Fatalf("expired code: %d", w.Code)
	}
}

func TestAuthorizeRefusesWhatItShould(t *testing.T) {
	e := newEnv(t)
	redirect := "https://claude.example.test/cb"
	client := e.register(redirect)
	// an unregistered redirect is never redirected to
	if w := e.do("GET", e.authorizeURL(client, "https://evil.example.test/cb", nil), nil, nil); w.Code != 400 || w.Header().Get("Location") != "" {
		t.Fatalf("unregistered redirect: %d %q", w.Code, w.Header().Get("Location"))
	}
	if w := e.do("GET", e.authorizeURL("nope", redirect, nil), nil, nil); w.Code != 400 {
		t.Fatalf("unknown client: %d", w.Code)
	}
	// after the redirect is trusted, problems go back to it
	bad := []url.Values{
		{"code_challenge_method": {"plain"}},
		{"code_challenge": {""}},
		{"response_type": {"token"}},
		{"resource": {"https://other.example.test/mcp"}},
	}
	for _, extra := range bad {
		w := e.do("GET", e.authorizeURL(client, redirect, extra), nil, nil)
		if w.Code != 303 || !strings.Contains(w.Header().Get("Location"), "error=") {
			t.Errorf("%v: %d %q", extra, w.Code, w.Header().Get("Location"))
		}
	}
}

func TestLoginRefusesAWrongPasswordAndThrottles(t *testing.T) {
	e := newEnv(t)
	redirect := "https://claude.example.test/cb"
	client := e.register(redirect)
	w := e.do("GET", e.authorizeURL(client, redirect, nil), nil, nil)
	req := hidden(t, w.Body.String())
	try := func(email, pw string) int {
		return e.do("POST", "/oauth/authorize/login", url.Values{"request": {req}, "email": {email}, "password": {pw}}, nil).Code
	}
	if c := try("an@example.test", "wrong"); c != 401 {
		t.Fatalf("wrong password: %d", c)
	}
	if c := try("nobody@example.test", "x"); c != 401 {
		t.Fatalf("unknown email must look the same: %d", c)
	}
	throttled := false
	for i := 0; i < 30; i++ {
		if try("an@example.test", "wrong") == 429 {
			throttled = true
			break
		}
	}
	if !throttled {
		t.Fatal("guesses were never throttled")
	}
	// consent without signing in is refused
	w = e.do("GET", e.authorizeURL(client, redirect, nil), nil, nil)
	fresh := hidden(t, w.Body.String())
	if w := e.do("POST", "/oauth/authorize/consent", url.Values{"request": {fresh}, "decision": {"allow"}, "scope": {"notes:read"}}, nil); w.Code != 403 {
		t.Fatalf("consent without sign-in: %d", w.Code)
	}
}

func TestPersonCanDropScopesOrRefuse(t *testing.T) {
	e := newEnv(t)
	redirect := "https://claude.example.test/cb"
	client := e.register(redirect)
	// asked for notes:read notes:write openid, allowed only notes:read (and a scope never asked for is ignored)
	loc := e.allow(e.signIn(client, redirect), "notes:read", "tasks:write")
	tok := parseTokens(t, e.exchange(client, redirect, loc.Query().Get("code"), verifier))
	if tok.Scope != "notes:read" || tok.IDToken != "" {
		t.Fatalf("scope: %+v", tok)
	}
	// refuse
	req := e.signIn(client, redirect)
	w := e.do("POST", "/oauth/authorize/consent", url.Values{"request": {req}, "decision": {"deny"}}, nil)
	if w.Code != 303 || !strings.Contains(w.Header().Get("Location"), "error=access_denied") {
		t.Fatalf("deny: %d %q", w.Code, w.Header().Get("Location"))
	}
	// the request cannot be used again
	if w := e.do("POST", "/oauth/authorize/consent", url.Values{"request": {req}, "decision": {"allow"}, "scope": {"notes:read"}}, nil); w.Code != 400 {
		t.Fatalf("reused request: %d", w.Code)
	}
}

func TestRefreshRotatesAndDetectsReuse(t *testing.T) {
	e := newEnv(t)
	redirect := "https://claude.example.test/cb"
	client := e.register(redirect)
	code := e.allow(e.signIn(client, redirect), "notes:read", "notes:write").Query().Get("code")
	first := parseTokens(t, e.exchange(client, redirect, code, verifier))
	refresh := func(tok string) *httptest.ResponseRecorder {
		return e.do("POST", "/oauth/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {tok}, "client_id": {client}}, nil)
	}
	second := parseTokens(t, refresh(first.RefreshToken))
	if second.RefreshToken == first.RefreshToken {
		t.Fatal("the refresh token was not rotated")
	}
	// a lost reply: the old token again, right away, still works
	third := parseTokens(t, refresh(first.RefreshToken))
	// but the one handed out in between is dead now
	if w := refresh(second.RefreshToken); w.Code != 400 {
		t.Fatalf("the discarded token should be refused: %d", w.Code)
	}
	// a retired token long after is theft: the whole grant ends
	e.now = e.now.Add(time.Minute)
	if w := refresh(first.RefreshToken); w.Code != 400 {
		t.Fatalf("reuse: %d", w.Code)
	}
	if w := refresh(third.RefreshToken); w.Code != 400 {
		t.Fatalf("after reuse the grant must be dead: %d", w.Code)
	}
	if _, err := e.srv.Verify(context.Background(), third.AccessToken); err == nil {
		// the access token may live up to the cache time, but not after it
		e.now = e.now.Add(10 * time.Second)
		if _, err := e.srv.Verify(context.Background(), third.AccessToken); err == nil {
			t.Fatal("an access token of a dead grant still verifies")
		}
	}
}

func TestRevokingAGrantStopsTheAgent(t *testing.T) {
	e := newEnv(t)
	redirect := "https://claude.example.test/cb"
	client := e.register(redirect)
	code := e.allow(e.signIn(client, redirect), "notes:read").Query().Get("code")
	tok := parseTokens(t, e.exchange(client, redirect, code, verifier))
	p, err := e.srv.Verify(context.Background(), tok.AccessToken)
	if err != nil {
		t.Fatal(err)
	}
	grants, _ := e.store.List(context.Background(), p.UserID, e.now)
	if len(grants) != 1 || grants[0].ClientName != "Claude" {
		t.Fatalf("grants: %+v", grants)
	}
	// another person cannot revoke it
	if err := e.store.Revoke(context.Background(), "22222222-2222-2222-2222-222222222222", p.GrantID); err == nil {
		t.Fatal("someone else revoked the grant")
	}
	if err := e.srv.Revoke(context.Background(), p.UserID, p.GrantID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.srv.Verify(context.Background(), tok.AccessToken); err == nil {
		t.Fatal("the token works after the grant was revoked")
	}
	// the revocation endpoint ends a grant by its refresh token and always answers 200
	code = e.allow(e.signIn(client, redirect), "notes:read").Query().Get("code")
	tok = parseTokens(t, e.exchange(client, redirect, code, verifier))
	if w := e.do("POST", "/oauth/revoke", url.Values{"token": {tok.RefreshToken}}, nil); w.Code != 200 {
		t.Fatalf("revoke: %d", w.Code)
	}
	if w := e.do("POST", "/oauth/revoke", url.Values{"token": {"unknown"}}, nil); w.Code != 200 {
		t.Fatalf("revoke unknown: %d", w.Code)
	}
	if w := e.do("POST", "/oauth/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {tok.RefreshToken}}, nil); w.Code != 400 {
		t.Fatalf("refresh after revoke: %d", w.Code)
	}
}

func TestTokensAreOnlyForTheirAudienceAndKey(t *testing.T) {
	e := newEnv(t)
	redirect := "https://claude.example.test/cb"
	client := e.register(redirect)
	code := e.allow(e.signIn(client, redirect), "notes:read").Query().Get("code")
	tok := parseTokens(t, e.exchange(client, redirect, code, verifier))
	if _, err := e.srv.Verify(context.Background(), tok.AccessToken+"x"); err == nil {
		t.Fatal("a damaged token verified")
	}
	e.now = e.now.Add(AccessLifetime + time.Second)
	if _, err := e.srv.Verify(context.Background(), tok.AccessToken); err == nil {
		t.Fatal("an expired token verified")
	}
	// the app's own access tokens are not accepted here, and the reverse
	own, _ := auth.NewTokens([]byte(strings.Repeat("k", 32)), func() time.Time { return e.now })
	appToken, _, _ := own.Issue("11111111-1111-1111-1111-111111111111", "sid")
	if _, err := e.srv.Verify(context.Background(), appToken); err == nil {
		t.Fatal("an app access token was accepted by the agent endpoint")
	}
	e.now = e.now.Add(-AccessLifetime)
	if _, err := own.Verify(tok.AccessToken); err == nil {
		t.Fatal("an agent token was accepted as an app access token")
	}
}

func TestRegistrationRules(t *testing.T) {
	e := newEnv(t)
	post := func(body string) int {
		r := httptest.NewRequest("POST", "/oauth/register", strings.NewReader(body))
		r.RemoteAddr = "198.51.100.7:1"
		w := httptest.NewRecorder()
		e.h.ServeHTTP(w, r)
		return w.Code
	}
	cases := map[string]int{
		`{"client_name":"A","redirect_uris":["https://a.example.test/cb"]}`:                                  201,
		`{"client_name":"A","redirect_uris":["http://127.0.0.1:3000/cb"]}`:                                   201,
		`{"client_name":"A","redirect_uris":["cursor://anysphere.cursor-mcp/oauth/callback"]}`:               201,
		`{"client_name":"A","redirect_uris":["http://evil.example.test/cb"]}`:                                400,
		`{"client_name":"A","redirect_uris":["javascript:alert(1)"]}`:                                        400,
		`{"client_name":"A","redirect_uris":["https://a.example.test/cb#frag"]}`:                             400,
		`{"client_name":"A","redirect_uris":[]}`:                                                             400,
		`{"client_name":"","redirect_uris":["https://a.example.test/cb"]}`:                                   400,
		`{"client_name":"A","redirect_uris":["https://a.example.test/cb"],"token_endpoint_auth_method":"x"}`: 400,
		`not json`: 400,
	}
	for body, want := range cases {
		if got := post(body); got != want {
			t.Errorf("%s: %d, want %d", body, got, want)
		}
	}
	// a loopback app may listen on any port
	if !sameRedirect("http://127.0.0.1/cb", "http://127.0.0.1:53211/cb") || sameRedirect("http://127.0.0.1/cb", "http://127.0.0.1:53211/other") {
		t.Error("loopback port rule")
	}
}

func TestDiscoveryDocuments(t *testing.T) {
	e := newEnv(t)
	for _, path := range []string{"/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"} {
		w := e.do("GET", path, nil, nil)
		var m map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &m)
		if w.Code != 200 || m["issuer"] != base || m["registration_endpoint"] != base+"/oauth/register" {
			t.Errorf("%s: %d %v", path, w.Code, m)
		}
		if methods, _ := m["code_challenge_methods_supported"].([]any); len(methods) != 1 || methods[0] != "S256" {
			t.Errorf("%s: PKCE methods %v", path, m["code_challenge_methods_supported"])
		}
	}
	w := e.do("GET", "/.well-known/oauth-protected-resource", nil, nil)
	if !strings.Contains(w.Body.String(), resource) || !strings.Contains(w.Body.String(), base) {
		t.Errorf("protected resource: %s", w.Body)
	}
	if w := e.do("GET", "/oauth/jwks.json", nil, nil); !strings.Contains(w.Body.String(), `"ES256"`) {
		t.Errorf("jwks: %s", w.Body)
	}
	if h := e.do("GET", "/oauth/authorize?client_id=x", nil, nil).Header(); !strings.Contains(h.Get("Content-Security-Policy"), "frame-ancestors 'none'") || h.Get("Cache-Control") != "no-store" {
		t.Errorf("headers: %v", h)
	}
}

func TestClientAddressBehindATrustedProxy(t *testing.T) {
	srv, err := New(Config{BaseURL: base, Resource: resource, Secret: []byte(strings.Repeat("k", 32)), TrustedProxies: []string{"10.0.0.0/8", "192.0.2.1"}},
		NewMemStore(), fakeAccounts{}, auth.NewThrottle(time.Now), audit.New(io.Discard), slog.New(slog.NewTextHandler(io.Discard, nil)), nil)
	if err != nil {
		t.Fatal(err)
	}
	ip := func(remote string, xff ...string) string {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = remote
		for _, h := range xff {
			r.Header.Add("X-Forwarded-For", h)
		}
		return srv.clientIP(r)
	}
	for _, c := range []struct{ got, want string }{
		{ip("203.0.113.9:1", "198.51.100.1"), "203.0.113.9"},         // not a proxy: the header is not believed
		{ip("10.1.2.3:1", "198.51.100.1"), "198.51.100.1"},           // a proxy: the client it reports
		{ip("10.1.2.3:1", "6.6.6.6, 198.51.100.1"), "198.51.100.1"},  // what a caller put further left is ignored
		{ip("10.1.2.3:1", "198.51.100.1, 10.9.9.9"), "198.51.100.1"}, // a second proxy in the chain is skipped
		{ip("192.0.2.1:1"), "192.0.2.1"},                             // no header: the proxy itself
		{ip("10.1.2.3:1", "not an ip"), "10.1.2.3"},                  // junk: the connecting address
	} {
		if c.got != c.want {
			t.Errorf("got %s, want %s", c.got, c.want)
		}
	}
	if _, err := New(Config{BaseURL: base, Resource: resource, Secret: []byte(strings.Repeat("k", 32)), TrustedProxies: []string{"nope"}},
		NewMemStore(), fakeAccounts{}, nil, nil, nil, nil); err == nil {
		t.Error("a bad proxy entry was accepted")
	}
}
