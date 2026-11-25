package oauth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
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

// fakeIDP stands in for Google: it remembers the challenge it was started with and gives a code for
// the account only to whoever holds the matching verifier, as auth.GoogleFlow does.
type fakeIDP struct {
	challenge string
	redirect  string
	fail      bool
	userID    string
}

func (f *fakeIDP) ID() string    { return "google" }
func (f *fakeIDP) Label() string { return "Google" }
func (f *fakeIDP) Start(_ context.Context, redirectURI, challenge string) (string, error) {
	if f.fail {
		return "", errors.New("down")
	}
	f.challenge, f.redirect = challenge, redirectURI
	return "https://idp.example.test/auth?state=x", nil
}
func (f *fakeIDP) Exchange(_ context.Context, code, verifier string) (string, error) {
	sum := sha256.Sum256([]byte(verifier))
	if code != "good-code" || base64.RawURLEncoding.EncodeToString(sum[:]) != f.challenge {
		return "", errors.New("refused")
	}
	return f.userID, nil
}

func (e *env) withIDP(idp *fakeIDP) {
	e.t.Helper()
	hash, _ := auth.HashPassword("x")
	accounts := fakeAccounts{users: map[string]*auth.User{"g@example.test": {ID: "22222222-2222-2222-2222-222222222222", Email: "g@example.test", PasswordHash: hash}}}
	idp.userID = "22222222-2222-2222-2222-222222222222"
	srv, err := New(Config{BaseURL: base, Resource: resource, Secret: []byte(strings.Repeat("k", 32)), Providers: []Provider{idp}},
		e.store, accounts, auth.NewThrottle(func() time.Time { return e.now }), audit.New(io.Discard),
		slog.New(slog.NewTextHandler(io.Discard, nil)), func() time.Time { return e.now })
	if err != nil {
		e.t.Fatal(err)
	}
	e.srv, e.h = srv, srv.Handler()
}

func (e *env) cookieOf(w *httptest.ResponseRecorder, name string) string {
	for _, c := range w.Result().Cookies() {
		if c.Name == name {
			return c.Value
		}
	}
	return ""
}

func (e *env) callback(cookie, query string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", "/oauth/authorize/google/callback?"+query, nil)
	r.RemoteAddr = "203.0.113.5:1"
	if cookie != "" {
		r.AddCookie(&http.Cookie{Name: "oauth_google", Value: cookie})
	}
	w := httptest.NewRecorder()
	e.h.ServeHTTP(w, r)
	return w
}

func TestSigningInWithAProvider(t *testing.T) {
	e := newEnv(t)
	idp := &fakeIDP{}
	e.withIDP(idp)
	redirect := "https://claude.example.test/cb"
	client := e.register(redirect)

	// the login page offers the provider next to the password
	page := e.do("GET", e.authorizeURL(client, redirect, nil), nil, nil).Body.String()
	if !strings.Contains(page, `action="/oauth/authorize/google"`) || !strings.Contains(page, "Google") {
		t.Fatalf("no provider button: %s", page)
	}
	req := hidden(t, page)

	// starting sends the person to the provider and keeps the request in a cookie of its own
	w := e.do("POST", "/oauth/authorize/google", url.Values{"request": {req}}, nil)
	if w.Code != 303 || w.Header().Get("Location") != "https://idp.example.test/auth?state=x" || idp.redirect != base+"/oauth/authorize/google/callback" {
		t.Fatalf("start: %d %q %q", w.Code, w.Header().Get("Location"), idp.redirect)
	}
	cookie := e.cookieOf(w, "oauth_google")
	if cookie != req {
		t.Fatalf("cookie %q", cookie)
	}
	for _, c := range w.Result().Cookies() {
		if !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || !c.Secure || c.Path != "/oauth/authorize/google" {
			t.Errorf("cookie flags: %+v", c)
		}
	}

	// coming back with the code shows the consent step for that account, and the flow goes on as usual
	w = e.callback(cookie, "code=good-code")
	if w.Code != 200 || !strings.Contains(w.Body.String(), "g@example.test") || !strings.Contains(w.Body.String(), "/oauth/authorize/consent") {
		t.Fatalf("callback: %d %s", w.Code, w.Body)
	}
	if e.cookieOf(w, "oauth_google") != "" {
		for _, c := range w.Result().Cookies() {
			if c.Name == "oauth_google" && c.MaxAge >= 0 {
				t.Error("the cookie was not cleared")
			}
		}
	}
	loc := e.allow(req, "notes:read")
	tok := parseTokens(t, e.exchange(client, redirect, loc.Query().Get("code"), verifier))
	p, err := e.srv.Verify(context.Background(), tok.AccessToken)
	if err != nil || p.UserID != idp.userID {
		t.Fatalf("the token is for %+v %v", p, err)
	}
}

func TestProviderSignInRefusals(t *testing.T) {
	redirect := "https://claude.example.test/cb"
	setup := func() (*env, *fakeIDP, string, string) {
		e := newEnv(t)
		idp := &fakeIDP{}
		e.withIDP(idp)
		client := e.register(redirect)
		req := hidden(t, e.do("GET", e.authorizeURL(client, redirect, nil), nil, nil).Body.String())
		w := e.do("POST", "/oauth/authorize/google", url.Values{"request": {req}}, nil)
		return e, idp, req, e.cookieOf(w, "oauth_google")
	}
	e, _, req, cookie := setup()
	if w := e.callback("", "code=good-code"); w.Code != 400 {
		t.Errorf("no cookie: %d", w.Code)
	}
	if w := e.callback("someone-elses-request", "code=good-code"); w.Code != 400 {
		t.Errorf("a cookie of no request: %d", w.Code)
	}
	if w := e.callback(cookie, "error=access_denied"); w.Code != 401 || !strings.Contains(w.Body.String(), "did not work") {
		t.Errorf("the person refused at the provider: %d", w.Code)
	}
	if w := e.callback(cookie, "code=forged"); w.Code != 401 {
		t.Errorf("a code the provider does not know: %d", w.Code)
	}
	// the request is still waiting, not signed in, so consent is refused
	if w := e.do("POST", "/oauth/authorize/consent", url.Values{"request": {req}, "decision": {"allow"}, "scope": {"notes:read"}}, nil); w.Code != 403 {
		t.Errorf("consent without sign-in: %d", w.Code)
	}
	// a code made for another request's verifier does not work for this one
	e2, idp2, _, cookie2 := setup()
	idp2.challenge = "another challenge"
	if w := e2.callback(cookie2, "code=good-code"); w.Code != 401 {
		t.Errorf("a code bound to another sign-in: %d", w.Code)
	}
	// an unknown provider and a provider that is down
	if w := e.do("POST", "/oauth/authorize/facebook", url.Values{"request": {req}}, nil); w.Code != 404 {
		t.Errorf("unknown provider: %d", w.Code)
	}
	e3 := newEnv(t)
	e3.withIDP(&fakeIDP{fail: true})
	client := e3.register(redirect)
	r3 := hidden(t, e3.do("GET", e3.authorizeURL(client, redirect, nil), nil, nil).Body.String())
	if w := e3.do("POST", "/oauth/authorize/google", url.Values{"request": {r3}}, nil); w.Code != 503 || !strings.Contains(w.Body.String(), "not available") {
		t.Errorf("a provider that is down: %d", w.Code)
	}
	// no provider, no button
	e4 := newEnv(t)
	c4 := e4.register(redirect)
	if body := e4.do("GET", e4.authorizeURL(c4, redirect, nil), nil, nil).Body.String(); strings.Contains(body, "/oauth/authorize/google") {
		t.Error("a button without a provider")
	}
	if w := e4.do("POST", "/oauth/authorize/google", url.Values{"request": {req}}, nil); w.Code != 404 {
		t.Errorf("provider route without a provider: %d", w.Code)
	}
}
