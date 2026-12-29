package auth

// Spike S2 (task T9): can Authboss serve password sign-in as a bearer-token JSON API, and does
// its OAuth2 module fit a link-only Google sign-in? The password tests exercise the real Authboss
// router. The Google tests exercise the fallback flow (x/oauth2 + go-oidc) against a fake OIDC
// provider, because reading the Authboss OAuth2 module showed it keeps its state in cookies, has no
// PKCE and does not verify ID tokens (see docs/vibebuild/p3a-api/spike-s2.md).

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"

	"note/api/internal/auth/fakeidp"
)

const testCost = 4 // bcrypt cost for tests only; production uses 12

func hash(t testing.TB, password string) string {
	t.Helper()
	h, err := bcrypt.GenerateFromPassword([]byte(password), testCost)
	if err != nil {
		t.Fatal(err)
	}
	return string(h)
}

type bossEnv struct {
	handler  http.Handler
	dir      *memDirectory
	sessions *memSessions
}

func newBossEnv(t testing.TB) bossEnv {
	t.Helper()
	dir := newMemDirectory()
	dir.add(User{ID: "u1", Email: "owner@example.test", Username: "owner", PasswordHash: hash(t, "correct horse battery")})
	sessions := newMemSessions()
	ab, err := NewBoss(dir, sessions, testCost)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.Handle("/v1/auth/", http.StripPrefix("/v1/auth", ab.LoadClientStateMiddleware(ab.Config.Core.Router)))
	return bossEnv{handler: mux, dir: dir, sessions: sessions}
}

func (e bossEnv) login(email, password string) *httptest.ResponseRecorder {
	body, _ := json.Marshal(map[string]string{"email": email, "password": password})
	req := httptest.NewRequest(http.MethodPost, "/v1/auth/login", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	return rec
}

// compareLoginTimes measures failed sign-ins as a and as b. Each trial times a batch of a and a
// batch of b back to back (alternating which goes first), so a burst of load hits both alike; the
// result is the fastest batch of each, the one least disturbed by other work on the machine. The
// batches are long because one sign-in at bcrypt cost 4 takes a fraction of a millisecond, below
// the clock's tick on some systems (Windows: about 0.5-1 ms), so single sign-ins cannot be timed.
func (e bossEnv) compareLoginTimes(a, b string) (timeA, timeB time.Duration) {
	const trials, rounds = 5, 40
	batch := func(identifier string) time.Duration {
		start := time.Now()
		for i := 0; i < rounds; i++ {
			e.login(identifier, "whatever password")
		}
		return time.Since(start)
	}
	for trial := 0; trial < trials; trial++ {
		var dA, dB time.Duration
		if trial%2 == 0 {
			dA = batch(a)
			dB = batch(b)
		} else {
			dB = batch(b)
			dA = batch(a)
		}
		if trial == 0 || dA < timeA {
			timeA = dA
		}
		if trial == 0 || dB < timeB {
			timeB = dB
		}
	}
	return timeA, timeB
}

func TestS2_PasswordLoginReturnsABearerToken(t *testing.T) {
	env := newBossEnv(t)
	for _, email := range []string{"owner@example.test", "OWNER@example.test", " owner@example.test "} {
		rec := env.login(email, "correct horse battery")
		if rec.Code != http.StatusOK {
			t.Fatalf("login as %q: %d %s", email, rec.Code, rec.Body)
		}
		var out map[string]json.RawMessage
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		keys := make([]string, 0, len(out))
		for k := range out {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		if strings.Join(keys, ",") != "access_expires_at,access_token,refresh_expires_at,refresh_token,user" {
			t.Fatalf("the answer has fields %v: %s", keys, rec.Body)
		}
		var pair struct {
			AccessToken      string `json:"access_token"`
			AccessExpiresAt  string `json:"access_expires_at"`
			RefreshToken     string `json:"refresh_token"`
			RefreshExpiresAt string `json:"refresh_expires_at"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &pair)
		claims, err := env.sessions.tokens.Verify(pair.AccessToken)
		if err != nil || claims.UserID != "u1" {
			t.Fatalf("the access token must be valid for the user: %+v %v", claims, err)
		}
		if id, err := env.sessions.Alive(context.Background(), claims.SessionID); err != nil || id != "u1" {
			t.Fatalf("the session must be alive (id=%q err=%v)", id, err)
		}
		access, err := time.Parse(time.RFC3339Nano, pair.AccessExpiresAt)
		if err != nil || !strings.HasSuffix(pair.AccessExpiresAt, "Z") || !access.Equal(claims.ExpiresAt) {
			t.Errorf("access_expires_at = %q, want the token's exp %v in UTC", pair.AccessExpiresAt, claims.ExpiresAt)
		}
		refresh, err := time.Parse(time.RFC3339Nano, pair.RefreshExpiresAt)
		if err != nil || !strings.HasSuffix(pair.RefreshExpiresAt, "Z") || refresh.Before(time.Now().Add(RefreshLifetime-time.Minute)) {
			t.Errorf("refresh_expires_at = %q", pair.RefreshExpiresAt)
		}
		if !strings.HasPrefix(pair.RefreshToken, "nr_") {
			t.Errorf("refresh_token = %q", pair.RefreshToken)
		}
		if _, err := env.sessions.Refresh(context.Background(), pair.RefreshToken); err != nil {
			t.Errorf("the refresh token must work: %v", err)
		}
	}
}

func TestS2_WrongPasswordAndUnknownUserLookIdentical(t *testing.T) {
	env := newBossEnv(t)
	wrong := env.login("owner@example.test", "not the password")
	unknown := env.login("nobody@example.test", "not the password")
	// Sign-in takes an email only: the account's username with its right password is refused
	// exactly like a wrong password.
	username := env.login("owner", "correct horse battery")
	notAnEmail := env.login("not an email at all", "correct horse battery")
	for name, rec := range map[string]*httptest.ResponseRecorder{"wrong": wrong, "unknown": unknown, "username": username, "not an email": notAnEmail} {
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s: status %d, want 401", name, rec.Code)
		}
		if rec.Body.String() != wrong.Body.String() {
			t.Errorf("%s: bodies differ:\n%s\n%s", name, rec.Body, wrong.Body)
		}
	}
	if strings.Contains(wrong.Body.String(), "token") {
		t.Errorf("a failed login must not return a token: %s", wrong.Body)
	}
	if env.sessions.n != 0 {
		t.Errorf("failed logins created %d session(s)", env.sessions.n)
	}
}

func TestS2_ASignInByUsernameStillCostsAHashComparison(t *testing.T) {
	env := newBossEnv(t)
	known, username := env.compareLoginTimes("owner@example.test", "owner")
	if username*5 < known {
		t.Errorf("a username answers much faster (%v) than an email (%v): timing reveals accounts", username, known)
	}
}

func TestS2_UnknownUserStillCostsAHashComparison(t *testing.T) {
	env := newBossEnv(t)
	known, unknown := env.compareLoginTimes("owner@example.test", "nobody@example.test")
	// With bcrypt cost 4 each comparison is about a millisecond; an unknown user that skipped the
	// comparison would be an order of magnitude faster. Allow generous noise.
	if unknown*5 < known {
		t.Errorf("unknown user is much faster (%v) than a known one (%v): timing reveals accounts", unknown, known)
	}
}

func TestS2_OversizedOrMalformedBodiesAreRejected(t *testing.T) {
	env := newBossEnv(t)
	for name, body := range map[string]string{
		"not json":  "email=owner@example.test",
		"too large": `{"email":"owner@example.test","password":"` + strings.Repeat("a", 100_000) + `"}`,
		"empty":     "",
	} {
		req := httptest.NewRequest(http.MethodPost, "/v1/auth/login", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		env.handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest && rec.Code != http.StatusUnauthorized {
			t.Errorf("%s: status %d", name, rec.Code)
		}
		if env.sessions.n != 0 {
			t.Errorf("%s: created a session", name)
		}
	}
}

// The sign-in module never authenticates a request from its client state: bearer tokens are
// checked by the HTTP layer (signature, expiry and a live session) on every request. A valid
// access token in the header therefore gives the sign-in module no user either.
func TestS2_SignInClientStateNeverAuthenticates(t *testing.T) {
	env := newBossEnv(t)
	var out struct {
		AccessToken string `json:"access_token"`
	}
	_ = json.Unmarshal(env.login("owner@example.test", "correct horse battery").Body.Bytes(), &out)
	if out.AccessToken == "" {
		t.Fatal("no access token")
	}
	rw := bearerState{}
	req := httptest.NewRequest(http.MethodGet, "/x", nil)
	req.Header.Set("Authorization", "Bearer "+out.AccessToken)
	state, err := rw.ReadState(req)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := state.Get("uid"); ok {
		t.Fatal("the sign-in module must not sign anyone in from its client state")
	}
	for _, header := range []string{"", "Bearer", "Bearer ", "Basic abc", "Bearer ns_unknown"} {
		r := httptest.NewRequest(http.MethodGet, "/x", nil)
		if header != "" {
			r.Header.Set("Authorization", header)
		}
		s, err := rw.ReadState(r)
		if err != nil {
			t.Fatalf("%q: %v", header, err)
		}
		if _, ok := s.Get("uid"); ok {
			t.Errorf("header %q must not authenticate", header)
		}
	}
	// A token in the query string or a cookie is never accepted.
	r := httptest.NewRequest(http.MethodGet, "/x?token="+out.AccessToken, nil)
	r.AddCookie(&http.Cookie{Name: "token", Value: out.AccessToken})
	if s, _ := rw.ReadState(r); s != nil {
		if _, ok := s.Get("uid"); ok {
			t.Error("tokens in the URL or a cookie must be ignored")
		}
	}
}

func TestS2_NoSignUpOrRecoveryRoutesAreMounted(t *testing.T) {
	env := newBossEnv(t)
	for _, path := range []string{"/v1/auth/register", "/v1/auth/recover", "/v1/auth/recover/end", "/v1/auth/confirm"} {
		for _, method := range []string{http.MethodGet, http.MethodPost} {
			rec := httptest.NewRecorder()
			env.handler.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader("{}")))
			if rec.Code != http.StatusNotFound {
				t.Errorf("%s %s answered %d, want 404", method, path, rec.Code)
			}
		}
	}
}

// ---- Google link-only flow (fallback implementation) ----

const appRedirect = "notes://auth/callback"

type googleEnv struct {
	idp   *fakeidp.IDP
	flow  *GoogleFlow
	dir   *memDirectory
	store *memFlows
}

func newGoogleEnv(t testing.TB) googleEnv { return newGoogleEnvWith(t, nil) }

// newGoogleEnvWith lets a test change the config (it sees the directory, to back a SignUp).
func newGoogleEnvWith(t testing.TB, tweak func(*GoogleConfig, *memDirectory)) googleEnv {
	t.Helper()
	idp := fakeidp.New(t)
	dir := newMemDirectory()
	dir.add(User{ID: "u1", Email: "owner@example.test", Username: "owner", PasswordHash: "x"})
	dir.add(User{ID: "u2", Email: "other@example.test", PasswordHash: "x"})
	store := newMemFlows()
	cfg := GoogleConfig{
		Issuer: idp.Issuer(), ClientID: idp.ClientID, ClientSecret: idp.ClientSecret,
		CallbackURL: "http://localhost/v1/auth/google/callback", AllowedRedirects: []string{appRedirect},
	}
	if tweak != nil {
		tweak(&cfg, dir)
	}
	flow, err := NewGoogleFlow(context.Background(), cfg, dir, store)
	if err != nil {
		t.Fatal(err)
	}
	return googleEnv{idp: idp, flow: flow, dir: dir, store: store}
}

// appChallenge returns a PKCE verifier and challenge the way the mobile app would make them.
func appChallenge() (verifier, challenge string) {
	verifier = strings.Repeat("v", 43)
	return verifier, S256(verifier)
}

// browse plays the user's browser: opens the authorization URL at the provider, follows its
// redirect, and returns the callback's query values.
func (g googleEnv) browse(t testing.TB, authURL string) (state, code string) {
	t.Helper()
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Get(authURL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	loc, err := url.Parse(resp.Header.Get("Location"))
	if err != nil || resp.StatusCode != http.StatusFound {
		t.Fatalf("the provider did not redirect (status %d, err %v)", resp.StatusCode, err)
	}
	return loc.Query().Get("state"), loc.Query().Get("code")
}

// signIn runs start -> provider -> callback and returns the redirect target (or the error).
func (g googleEnv) signIn(t testing.TB, claims fakeidp.Claims, challenge string) (string, error) {
	t.Helper()
	g.idp.SignInAs(claims)
	authURL, err := g.flow.Start(context.Background(), appRedirect, challenge)
	if err != nil {
		return "", err
	}
	state, code := g.browse(t, authURL)
	return g.flow.Callback(context.Background(), state, code)
}

func codeFrom(t testing.TB, target string) string {
	t.Helper()
	u, err := url.Parse(target)
	if err != nil || u.Query().Get("code") == "" {
		t.Fatalf("no login code in %q (%v)", target, err)
	}
	return u.Query().Get("code")
}

func TestS2_GoogleLinkedIdentitySignsIn(t *testing.T) {
	g := newGoogleEnv(t)
	if err := g.dir.LinkIdentity(context.Background(), "u1", "google", "sub-1", "owner@example.test"); err != nil {
		t.Fatal(err)
	}
	verifier, challenge := appChallenge()
	target, err := g.signIn(t, fakeidp.Claims{Subject: "sub-1", Email: "owner@example.test", EmailVerified: true}, challenge)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(target, appRedirect+"?") {
		t.Fatalf("redirect = %q", target)
	}
	uid, err := g.flow.Exchange(context.Background(), codeFrom(t, target), verifier)
	if err != nil || uid != "u1" {
		t.Fatalf("exchange = %q %v", uid, err)
	}
}

func TestS2_GoogleVerifiedEmailMatchLinksTheAccount(t *testing.T) {
	g := newGoogleEnv(t)
	verifier, challenge := appChallenge()
	target, err := g.signIn(t, fakeidp.Claims{Subject: "sub-new", Email: "Owner@Example.test", EmailVerified: true}, challenge)
	if err != nil {
		t.Fatal(err)
	}
	if uid, err := g.flow.Exchange(context.Background(), codeFrom(t, target), verifier); err != nil || uid != "u1" {
		t.Fatalf("exchange = %q %v", uid, err)
	}
	if u, err := g.dir.FindByIdentity(context.Background(), "google", "sub-new"); err != nil || u.ID != "u1" {
		t.Fatalf("the identity must now be linked to u1: %v %v", u, err)
	}
}

func TestS2_GoogleUnknownIdentityCreatesNothing(t *testing.T) {
	g := newGoogleEnv(t)
	_, challenge := appChallenge()
	users := len(g.dir.users)
	_, err := g.signIn(t, fakeidp.Claims{Subject: "stranger", Email: "stranger@example.test", EmailVerified: true}, challenge)
	if err == nil || !isErr(err, ErrUnknownIdentity) {
		t.Fatalf("expected ErrUnknownIdentity, got %v", err)
	}
	if len(g.dir.users) != users || g.dir.writes != 0 || len(g.store.codes) != 0 {
		t.Errorf("an unknown identity must create no user, link or login code (users %d->%d, writes %d, codes %d)",
			users, len(g.dir.users), g.dir.writes, len(g.store.codes))
	}
}

// memSignUp backs GoogleConfig.SignUp with the in-memory directory and counts its calls.
func memSignUp(dir *memDirectory, calls *int) func(context.Context, string, string) (*User, error) {
	return func(ctx context.Context, email, subject string) (*User, error) {
		*calls++
		if _, err := dir.FindByEmail(ctx, email); err == nil {
			return nil, ErrAccountExists
		}
		u := dir.add(User{ID: "new-" + subject, Email: email})
		if err := dir.LinkIdentity(ctx, u.ID, "google", subject, email); err != nil {
			return nil, err
		}
		return u, nil
	}
}

func TestS2_GoogleSignUpCreatesAnAccountForANewVerifiedEmail(t *testing.T) {
	calls := 0
	g := newGoogleEnvWith(t, func(c *GoogleConfig, d *memDirectory) { c.SignUp = memSignUp(d, &calls) })
	verifier, challenge := appChallenge()
	claims := fakeidp.Claims{Subject: "fresh", Email: "fresh@example.test", EmailVerified: true}
	target, err := g.signIn(t, claims, challenge)
	if err != nil {
		t.Fatal(err)
	}
	if uid, err := g.flow.Exchange(context.Background(), codeFrom(t, target), verifier); err != nil || uid != "new-fresh" {
		t.Fatalf("exchange = %q %v", uid, err)
	}
	// the next sign-in finds the linked identity and creates nothing more
	verifier, challenge = appChallenge()
	target, err = g.signIn(t, claims, challenge)
	if err != nil {
		t.Fatal(err)
	}
	if uid, err := g.flow.Exchange(context.Background(), codeFrom(t, target), verifier); err != nil || uid != "new-fresh" {
		t.Fatalf("second exchange = %q %v", uid, err)
	}
	if calls != 1 {
		t.Errorf("SignUp ran %d times, want 1", calls)
	}
}

func TestS2_GoogleSignUpNeverForAnUnverifiedEmailOrAnExistingAccount(t *testing.T) {
	calls := 0
	g := newGoogleEnvWith(t, func(c *GoogleConfig, d *memDirectory) { c.SignUp = memSignUp(d, &calls) })
	_, challenge := appChallenge()
	_, err := g.signIn(t, fakeidp.Claims{Subject: "s1", Email: "fresh@example.test", EmailVerified: false}, challenge)
	if !isErr(err, ErrUnknownIdentity) || calls != 0 {
		t.Fatalf("unverified email: err %v, SignUp calls %d", err, calls)
	}
	// an existing account is linked, never created again
	verifier, challenge := appChallenge()
	target, err := g.signIn(t, fakeidp.Claims{Subject: "s2", Email: "owner@example.test", EmailVerified: true}, challenge)
	if err != nil {
		t.Fatal(err)
	}
	if uid, err := g.flow.Exchange(context.Background(), codeFrom(t, target), verifier); err != nil || uid != "u1" || calls != 0 {
		t.Fatalf("existing account: uid %q err %v calls %d", uid, err, calls)
	}
}

func TestS2_GoogleSignUpLosingARaceIsARefusal(t *testing.T) {
	g := newGoogleEnvWith(t, func(c *GoogleConfig, _ *memDirectory) {
		c.SignUp = func(context.Context, string, string) (*User, error) { return nil, ErrAccountExists }
	})
	_, challenge := appChallenge()
	target, err := g.signIn(t, fakeidp.Claims{Subject: "s3", Email: "race@example.test", EmailVerified: true}, challenge)
	if !isErr(err, ErrUnknownIdentity) || !strings.Contains(target, "error="+ErrCodeSignInRefused) {
		t.Fatalf("target %q err %v", target, err)
	}
	if len(g.store.codes) != 0 {
		t.Error("a refused sign-up must leave no login code")
	}
}

func TestS2_GoogleRefusesWhatItShould(t *testing.T) {
	_, challenge := appChallenge()
	valid := fakeidp.Claims{Subject: "sub-x", Email: "owner@example.test", EmailVerified: true}
	cases := map[string]func(c fakeidp.Claims) fakeidp.Claims{
		"unverified email":     func(c fakeidp.Claims) fakeidp.Claims { c.EmailVerified = false; return c },
		"wrong issuer":         func(c fakeidp.Claims) fakeidp.Claims { c.IssuerOverride = "https://evil.example"; return c },
		"wrong audience":       func(c fakeidp.Claims) fakeidp.Claims { c.AudienceOverride = "someone-else"; return c },
		"wrong nonce":          func(c fakeidp.Claims) fakeidp.Claims { c.NonceOverride = "replayed-nonce"; return c },
		"expired id token":     func(c fakeidp.Claims) fakeidp.Claims { c.Expired = true; return c },
		"state does not match": func(c fakeidp.Claims) fakeidp.Claims { c.StateOverride = "forged-state"; return c },
	}
	for name, corrupt := range cases {
		t.Run(name, func(t *testing.T) {
			g := newGoogleEnv(t)
			_, err := g.signIn(t, corrupt(valid), challenge)
			if err == nil {
				t.Fatal("expected a refusal")
			}
			if len(g.store.codes) != 0 || g.dir.writes != 0 {
				t.Errorf("a refused sign-in must create no code and no link (codes %d, writes %d)", len(g.store.codes), g.dir.writes)
			}
		})
	}
}

func TestS2_GoogleStateIsSingleUse(t *testing.T) {
	g := newGoogleEnv(t)
	_, challenge := appChallenge()
	g.idp.SignInAs(fakeidp.Claims{Subject: "sub-1", Email: "owner@example.test", EmailVerified: true})
	authURL, err := g.flow.Start(context.Background(), appRedirect, challenge)
	if err != nil {
		t.Fatal(err)
	}
	state, code := g.browse(t, authURL)
	if _, err := g.flow.Callback(context.Background(), state, code); err != nil {
		t.Fatal(err)
	}
	if _, err := g.flow.Callback(context.Background(), state, code); !isErr(err, ErrBadState) {
		t.Errorf("replaying the callback must fail with ErrBadState, got %v", err)
	}
	if _, err := g.flow.Callback(context.Background(), "", "code"); !isErr(err, ErrBadState) {
		t.Errorf("a missing state must fail with ErrBadState, got %v", err)
	}
	if _, err := g.flow.Callback(context.Background(), "never-issued", "code"); !isErr(err, ErrBadState) {
		t.Errorf("an unknown state must fail with ErrBadState, got %v", err)
	}
}

func TestS2_GoogleLoginCodeNeedsTheAppsVerifierAndWorksOnce(t *testing.T) {
	g := newGoogleEnv(t)
	verifier, challenge := appChallenge()
	claims := fakeidp.Claims{Subject: "sub-1", Email: "owner@example.test", EmailVerified: true}
	target, err := g.signIn(t, claims, challenge)
	if err != nil {
		t.Fatal(err)
	}
	code := codeFrom(t, target)
	if _, err := g.flow.Exchange(context.Background(), code, strings.Repeat("w", 43)); !isErr(err, ErrBadCode) {
		t.Errorf("a wrong verifier must fail with ErrBadCode, got %v", err)
	}
	// The failed attempt burned the code: even the right verifier no longer works.
	if _, err := g.flow.Exchange(context.Background(), code, verifier); !isErr(err, ErrBadCode) {
		t.Errorf("a code must be single use, got %v", err)
	}
	target, _ = g.signIn(t, claims, challenge)
	if _, err := g.flow.Exchange(context.Background(), codeFrom(t, target), verifier); err != nil {
		t.Errorf("a fresh code with the right verifier must work: %v", err)
	}
	if _, err := g.flow.Exchange(context.Background(), "never-issued", verifier); !isErr(err, ErrBadCode) {
		t.Errorf("an unknown code: %v", err)
	}
}

func TestS2_GoogleLoginCodeExpires(t *testing.T) {
	g := newGoogleEnv(t)
	now := time.Now()
	g.flow.now = func() time.Time { return now }
	verifier, challenge := appChallenge()
	target, err := g.signIn(t, fakeidp.Claims{Subject: "sub-1", Email: "owner@example.test", EmailVerified: true}, challenge)
	if err != nil {
		t.Fatal(err)
	}
	g.flow.now = func() time.Time { return now.Add(2 * time.Minute) }
	if _, err := g.flow.Exchange(context.Background(), codeFrom(t, target), verifier); !isErr(err, ErrBadCode) {
		t.Errorf("a code older than 60 seconds must be refused, got %v", err)
	}
}

func TestS2_GoogleChangedEmailDoesNotChangeWhoSignsIn(t *testing.T) {
	g := newGoogleEnv(t)
	if err := g.dir.LinkIdentity(context.Background(), "u1", "google", "sub-1", "owner@example.test"); err != nil {
		t.Fatal(err)
	}
	verifier, challenge := appChallenge()
	// Google now reports the OTHER user's email for the same subject. The subject is what counts.
	target, err := g.signIn(t, fakeidp.Claims{Subject: "sub-1", Email: "other@example.test", EmailVerified: true}, challenge)
	if err != nil {
		t.Fatal(err)
	}
	if uid, err := g.flow.Exchange(context.Background(), codeFrom(t, target), verifier); err != nil || uid != "u1" {
		t.Fatalf("a changed email must not move the sign-in to another account: %q %v", uid, err)
	}
}

func TestS2_SecondGoogleAccountWithTheSameEmailIsRefused(t *testing.T) {
	g := newGoogleEnv(t)
	if err := g.dir.LinkIdentity(context.Background(), "u1", "google", "sub-1", "owner@example.test"); err != nil {
		t.Fatal(err)
	}
	_, challenge := appChallenge()
	writes := g.dir.writes
	_, err := g.signIn(t, fakeidp.Claims{Subject: "sub-impostor", Email: "owner@example.test", EmailVerified: true}, challenge)
	if !isErr(err, ErrUnknownIdentity) {
		t.Fatalf("a second Google account must not take over by email: %v", err)
	}
	if g.dir.writes != writes {
		t.Error("nothing may be linked")
	}
}

func TestS2_GoogleStartChecksRedirectAndChallenge(t *testing.T) {
	g := newGoogleEnv(t)
	_, challenge := appChallenge()
	for name, args := range map[string][2]string{
		"redirect not allowed": {"https://evil.example/cb", challenge},
		"empty redirect":       {"", challenge},
		"missing challenge":    {appRedirect, ""},
		"short challenge":      {appRedirect, "abc"},
	} {
		if _, err := g.flow.Start(context.Background(), args[0], args[1]); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
	if len(g.store.flows) != 0 {
		t.Error("refused starts must store nothing")
	}
}

func TestS2_GoogleFlowExpires(t *testing.T) {
	g := newGoogleEnv(t)
	now := time.Now()
	g.flow.now = func() time.Time { return now }
	_, challenge := appChallenge()
	g.idp.SignInAs(fakeidp.Claims{Subject: "sub-1", Email: "owner@example.test", EmailVerified: true})
	authURL, err := g.flow.Start(context.Background(), appRedirect, challenge)
	if err != nil {
		t.Fatal(err)
	}
	state, code := g.browse(t, authURL)
	g.flow.now = func() time.Time { return now.Add(11 * time.Minute) }
	if _, err := g.flow.Callback(context.Background(), state, code); !isErr(err, ErrBadState) {
		t.Errorf("a flow older than 10 minutes must be refused, got %v", err)
	}
}

func TestS2_AuthorizationRequestCarriesPKCEAndNonce(t *testing.T) {
	g := newGoogleEnv(t)
	_, challenge := appChallenge()
	authURL, err := g.flow.Start(context.Background(), appRedirect, challenge)
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(authURL)
	q := u.Query()
	if q.Get("code_challenge") == "" || q.Get("code_challenge_method") != "S256" {
		t.Errorf("the request to the provider must use PKCE S256: %v", q)
	}
	if q.Get("nonce") == "" || q.Get("state") == "" {
		t.Errorf("the request must carry a state and a nonce: %v", q)
	}
	if q.Get("code_challenge") == challenge {
		t.Error("the provider leg must use its own verifier, not the app's challenge")
	}
}

func TestS2_ExchangeChecksTheVerifierFormat(t *testing.T) {
	g := newGoogleEnv(t)
	_, challenge := appChallenge()
	target, err := g.signIn(t, fakeidp.Claims{Subject: "sub-1", Email: "owner@example.test", EmailVerified: true}, challenge)
	if err != nil {
		t.Fatal(err)
	}
	code := codeFrom(t, target)
	for name, verifier := range map[string]string{
		"too short":   "abc",
		"too long":    strings.Repeat("v", 129),
		"bad charset": strings.Repeat("v", 42) + " ",
		"empty":       "",
		"huge":        strings.Repeat("v", 1<<20),
	} {
		if _, err := g.flow.Exchange(context.Background(), code, verifier); !isErr(err, ErrBadCode) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestS2_LoginResponseIsNotCacheable(t *testing.T) {
	env := newBossEnv(t)
	rec := env.login("owner@example.test", "correct horse battery")
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", rec.Header().Get("Cache-Control"))
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Errorf("Content-Type = %q", ct)
	}
}

func TestS2_MalformedLoginBodiesAreExactly400(t *testing.T) {
	env := newBossEnv(t)
	for name, body := range map[string]string{
		"not json": "email=owner@example.test", "empty": "", "missing password": `{"email":"owner@example.test"}`,
		"missing email": `{"password":"x"}`, "too large": `{"email":"owner@example.test","password":"` + strings.Repeat("a", 100_000) + `"}`,
	} {
		req := httptest.NewRequest(http.MethodPost, "/v1/auth/login", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		env.handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400", name, rec.Code)
		}
	}
}

func TestS2_AccountWithoutAPasswordCostsTheSameAndCannotSignIn(t *testing.T) {
	env := newBossEnv(t)
	env.dir.add(User{ID: "u9", Email: "googleonly@example.test", PasswordHash: ""})
	rec := env.login("googleonly@example.test", "anything at all")
	if rec.Code != http.StatusUnauthorized || env.sessions.n != 0 {
		t.Fatalf("an account without a password must not sign in: %d, sessions %d", rec.Code, env.sessions.n)
	}
	known, noPassword := env.compareLoginTimes("owner@example.test", "googleonly@example.test")
	if noPassword*5 < known {
		t.Errorf("a password-less account answers much faster (%v) than a normal one (%v): timing reveals which accounts exist", noPassword, known)
	}
}

// ---- link flow and error redirects (T16) ----

func (g googleEnv) runLink(t testing.TB, userID string, claims fakeidp.Claims) (string, error) {
	t.Helper()
	g.idp.SignInAs(claims)
	_, challenge := appChallenge()
	authURL, err := g.flow.StartLink(context.Background(), userID, appRedirect, challenge)
	if err != nil {
		t.Fatal(err)
	}
	state, code := g.browse(t, authURL)
	return g.flow.Callback(context.Background(), state, code)
}

func TestT16_FailuresRedirectTheAppWithAShortCodeThatRevealsNothing(t *testing.T) {
	g := newGoogleEnv(t)
	_, challenge := appChallenge()
	// Unknown identity: the code is the same whether or not an account with that email exists.
	known, _ := g.signIn(t, fakeidp.Claims{Subject: "x1", Email: "owner@example.test", EmailVerified: false}, challenge)
	unknown, _ := g.signIn(t, fakeidp.Claims{Subject: "x2", Email: "nobody@example.test", EmailVerified: false}, challenge)
	if known != unknown || !strings.Contains(known, "error="+ErrCodeSignInRefused) {
		t.Errorf("both refusals must look identical:\n%s\n%s", known, unknown)
	}
	// A broken ID token gives the generic failure code, not the reason.
	bad, err := g.signIn(t, fakeidp.Claims{Subject: "x3", Email: "owner@example.test", EmailVerified: true, IssuerOverride: "https://evil.example"}, challenge)
	if err == nil || !strings.Contains(bad, "error="+ErrCodeFailed) || strings.Contains(bad, "evil") {
		t.Errorf("a failed verification must redirect with a generic code: %q %v", bad, err)
	}
}

func TestT16_ProviderErrorConsumesTheFlowAndRedirects(t *testing.T) {
	g := newGoogleEnv(t)
	_, challenge := appChallenge()
	authURL, err := g.flow.Start(context.Background(), appRedirect, challenge)
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(authURL)
	state := u.Query().Get("state")
	target, err := g.flow.ProviderError(context.Background(), state)
	if err != nil || !strings.Contains(target, "error="+ErrCodeDenied) {
		t.Fatalf("access_denied must send the app back: %q %v", target, err)
	}
	if len(g.store.flows) != 0 {
		t.Error("the flow must be consumed, not left to expire")
	}
	if _, err := g.flow.ProviderError(context.Background(), state); !isErr(err, ErrBadState) {
		t.Errorf("a second use of the state must fail: %v", err)
	}
}

func TestT16_UnknownStateGivesNoRedirect(t *testing.T) {
	g := newGoogleEnv(t)
	target, err := g.flow.Callback(context.Background(), "forged", "code")
	if target != "" || !isErr(err, ErrBadState) {
		t.Errorf("without a trusted flow there is nowhere safe to redirect: %q %v", target, err)
	}
}

func (g googleEnv) linkCode(t testing.TB, target string) string {
	t.Helper()
	u, err := url.Parse(target)
	if err != nil || u.Query().Get("link_code") == "" {
		t.Fatalf("no link code in %q (%v)", target, err)
	}
	return u.Query().Get("link_code")
}

func (g googleEnv) complete(userID, code, verifier string) error {
	return CompleteLink(context.Background(), g.store, g.dir, g.flow.now, userID, code, verifier)
}

func TestT16_LinkIsCompletedOnlyBySessionHoldingTheVerifier(t *testing.T) {
	g := newGoogleEnv(t)
	verifier, _ := appChallenge()
	target, err := g.runLink(t, "u1", fakeidp.Claims{Subject: "sub-link", Email: "anything@elsewhere.test", EmailVerified: false})
	if err != nil {
		t.Fatalf("callback: %v", err)
	}
	u, _ := url.Parse(target)
	if u.Query().Get("linked") != "" || u.Query().Get("code") != "" {
		t.Errorf("a link callback gives a link code only: %s", target)
	}
	if _, err := g.dir.FindByIdentity(context.Background(), "google", "sub-link"); !errors.Is(err, ErrUserNotFound) {
		t.Fatal("the callback alone must not link anything: whoever approved Google may not be the account owner")
	}
	if len(g.store.codes) != 1 {
		t.Fatalf("one link code expected, got %d", len(g.store.codes))
	}
	code := g.linkCode(t, target)
	if err := g.complete("u1", code, verifier); err != nil {
		t.Fatalf("the starting session completes the link: %v", err)
	}
	if got, err := g.dir.FindByIdentity(context.Background(), "google", "sub-link"); err != nil || got.ID != "u1" {
		t.Errorf("now linked to the signed-in user: %v %v", got, err)
	}
	if err := g.complete("u1", code, verifier); !isErr(err, ErrBadCode) {
		t.Errorf("a link code is single use: %v", err)
	}
}

func TestT16_AnAttackerCannotLinkAVictimsGoogleIdentityToTheirAccount(t *testing.T) {
	g := newGoogleEnv(t)
	attackerVerifier, _ := appChallenge()
	// The attacker (u1) starts a link flow and hands the Google URL to a victim, who approves it with
	// their own Google account. The callback lands in the victim's browser.
	target, err := g.runLink(t, "u1", fakeidp.Claims{Subject: "victim-sub", Email: "victim@example.test", EmailVerified: true})
	if err != nil {
		t.Fatal(err)
	}
	code := g.linkCode(t, target)
	// The code was delivered to the victim's device: the attacker does not have it. Even so, nothing
	// is linked until a session completes it, and the victim's own session cannot (wrong user).
	if err := g.complete("u2", code, attackerVerifier); !isErr(err, ErrBadCode) {
		t.Errorf("a different signed-in user must not complete the link: %v", err)
	}
	if _, err := g.dir.FindByIdentity(context.Background(), "google", "victim-sub"); !errors.Is(err, ErrUserNotFound) {
		t.Fatal("the victim's Google identity must not end up linked to anyone")
	}
	// Even the right user, without the app's verifier, cannot use a stolen code.
	target, _ = g.runLink(t, "u1", fakeidp.Claims{Subject: "victim-sub", Email: "victim@example.test", EmailVerified: true})
	if err := g.complete("u1", g.linkCode(t, target), strings.Repeat("w", 43)); !isErr(err, ErrBadCode) {
		t.Errorf("without the verifier the code is useless: %v", err)
	}
}

func TestT16_CodesOnlyWorkForTheirOwnKind(t *testing.T) {
	g := newGoogleEnv(t)
	verifier, challenge := appChallenge()
	loginTarget, err := g.signIn(t, fakeidp.Claims{Subject: "sub-1", Email: "owner@example.test", EmailVerified: true}, challenge)
	if err != nil {
		t.Fatal(err)
	}
	if err := g.complete("u1", codeFrom(t, loginTarget), verifier); !isErr(err, ErrBadCode) {
		t.Errorf("a login code must not complete a link: %v", err)
	}
	linkTarget, err := g.runLink(t, "u2", fakeidp.Claims{Subject: "sub-2", Email: "other@example.test", EmailVerified: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.flow.Exchange(context.Background(), g.linkCode(t, linkTarget), verifier); !isErr(err, ErrBadCode) {
		t.Errorf("a link code must never sign anyone in: %v", err)
	}
}

func TestT16_LinkCompletionRefusesTakenIdentitiesAndSecondLinks(t *testing.T) {
	g := newGoogleEnv(t)
	verifier, _ := appChallenge()
	if err := g.dir.LinkIdentity(context.Background(), "u2", "google", "sub-taken", "other@example.test"); err != nil {
		t.Fatal(err)
	}
	target, err := g.runLink(t, "u1", fakeidp.Claims{Subject: "sub-taken", Email: "x@example.test", EmailVerified: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := g.complete("u1", g.linkCode(t, target), verifier); !isErr(err, ErrIdentityTaken) {
		t.Errorf("an identity of another account must be refused: %v", err)
	}
	target, _ = g.runLink(t, "u1", fakeidp.Claims{Subject: "sub-first", Email: "x@example.test", EmailVerified: true})
	if err := g.complete("u1", g.linkCode(t, target), verifier); err != nil {
		t.Fatal(err)
	}
	target, _ = g.runLink(t, "u1", fakeidp.Claims{Subject: "sub-second", Email: "x@example.test", EmailVerified: true})
	if err := g.complete("u1", g.linkCode(t, target), verifier); !isErr(err, ErrAlreadyLinked) {
		t.Errorf("a second Google identity on one account must be refused: %v", err)
	}
}
