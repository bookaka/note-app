//go:build integration

package httpapi_test

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"testing"
	"time"

	"note/api/internal/apitest"
	"note/api/internal/auth"
	"note/api/internal/auth/fakeidp"
	"note/api/internal/httpapi"
	"note/api/internal/logx"
	"note/api/internal/testdb"
)

const appRedirect = "notes://auth/callback"

type googleEnv struct {
	authEnv
	idp      *fakeidp.IDP
	flows    *auth.PGFlows
	verifier string
}

func newGoogleEnv(t *testing.T, configured bool) googleEnv {
	t.Helper()
	pool := testdb.New(t)
	sessions, tokens, alive := newSessions(t, pool)
	accounts := auth.NewPGAccounts(pool)
	flows := auth.NewPGFlows(pool)
	idp := fakeidp.New(t)
	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.UTC)
	clock := &now
	boss, err := auth.NewBossHandler(accounts, sessions, testCost)
	if err != nil {
		t.Fatal(err)
	}
	cfg := auth.GoogleConfig{
		Issuer: idp.Issuer(), ClientID: idp.ClientID, ClientSecret: idp.ClientSecret,
		CallbackURL: "http://localhost/v1/auth/google/callback", AllowedRedirects: []string{appRedirect},
	}
	if !configured {
		cfg.ClientID, cfg.ClientSecret = "", ""
	}
	throttle := auth.NewThrottle(func() time.Time { return *clock })
	router := httpapi.NewRouter(httpapi.Deps{
		DB: pool, Tokens: tokens, Sessions: alive, Logger: logx.New(io.Discard, slog.LevelError), ServerVersion: "test",
		Auth: &httpapi.AuthDeps{
			Accounts: accounts, Store: sessions, Throttle: throttle, Boss: boss, Flows: flows,
			Google:  auth.LazyGoogle(cfg, accounts, flows),
			Limiter: auth.NewLimiter(func() time.Time { return *clock }, 20, time.Minute),
		},
	})
	client := apitest.New(t, router.Handler())
	client.RemoteAddr = "198.51.100.1:5000"
	addUser(t, pool, "owner@example.test", "boss", ownerPassword, false)
	return googleEnv{
		authEnv:  authEnv{pool: pool, client: client, sessions: sessions, throttle: throttle, clock: clock},
		idp:      idp,
		flows:    flows,
		verifier: strings.Repeat("v", 43),
	}
}

func (g googleEnv) challenge() string { return auth.S256(g.verifier) }

// browse plays the browser: open Google's authorization URL, then the server's callback with what
// Google redirected with. It returns the callback's response.
func (g googleEnv) browse(t *testing.T, authorizationURL string) apitest.Response {
	t.Helper()
	noFollow := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := noFollow.Get(authorizationURL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	loc, err := url.Parse(resp.Header.Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	return g.client.Do("GET", "/v1/auth/google/callback?"+loc.RawQuery, nil)
}

func (g googleEnv) startSignIn(t *testing.T, claims fakeidp.Claims) string {
	t.Helper()
	g.idp.SignInAs(claims)
	resp := g.client.Do("POST", "/v1/auth/google/start", map[string]string{"redirect_uri": appRedirect, "code_challenge": g.challenge()})
	if resp.Status != 200 {
		t.Fatalf("start: %d %s", resp.Status, resp.Body)
	}
	var out struct {
		URL string `json:"authorization_url"`
	}
	resp.JSON(t, &out)
	return out.URL
}

func location(t *testing.T, resp apitest.Response) *url.URL {
	t.Helper()
	if resp.Status != http.StatusFound {
		t.Fatalf("expected a redirect, got %d %s", resp.Status, resp.Body)
	}
	u, err := url.Parse(resp.Header.Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func (g googleEnv) exchange(code, verifier string) apitest.Response {
	return g.client.Do("POST", "/v1/auth/exchange", map[string]string{"code": code, "code_verifier": verifier})
}

func (g googleEnv) linkGoogle(t *testing.T, token, subject string) {
	t.Helper()
	g.idp.SignInAs(fakeidp.Claims{Subject: subject, Email: "owner@example.test", EmailVerified: true})
	resp := g.client.Do("POST", "/v1/auth/google/link/start", map[string]string{"redirect_uri": appRedirect, "code_challenge": g.challenge(), "password": ownerPassword}, bearer(token)...)
	if resp.Status != 200 {
		t.Fatalf("link start: %d %s", resp.Status, resp.Body)
	}
	var out struct {
		URL string `json:"authorization_url"`
	}
	resp.JSON(t, &out)
	cb := g.browse(t, out.URL)
	loc := location(t, cb)
	code := loc.Query().Get("link_code")
	if code == "" || loc.Query().Get("linked") != "" {
		t.Fatalf("the callback must hand over a link code, not link: %s", loc)
	}
	var n int
	_ = g.pool.QueryRow(context.Background(), `SELECT count(*) FROM oauth_identities WHERE subject = $1`, subject).Scan(&n)
	if n != 0 {
		t.Fatalf("nothing may be linked before the session completes the link, found %d", n)
	}
	done := g.client.Do("POST", "/v1/auth/google/link/complete", map[string]string{"code": code, "code_verifier": g.verifier}, bearer(token)...)
	if done.Status != http.StatusNoContent {
		t.Fatalf("complete: %d %s", done.Status, done.Body)
	}
}

func ownerToken(t *testing.T, g googleEnv) string {
	t.Helper()
	var out loginOut
	login(t, g.authEnv, "owner@example.test", ownerPassword).JSON(t, &out)
	return out.AccessToken
}

func TestGoogleSignInEndToEndForALinkedAccount(t *testing.T) {
	g := newGoogleEnv(t, true)
	token := ownerToken(t, g)
	g.linkGoogle(t, token, "sub-owner")

	authURL := g.startSignIn(t, fakeidp.Claims{Subject: "sub-owner", Email: "whatever@else.test", EmailVerified: false})
	cb := g.browse(t, authURL)
	loc := location(t, cb)
	if !strings.HasPrefix(loc.String(), appRedirect+"?") || loc.Query().Get("code") == "" {
		t.Fatalf("callback redirect: %s", loc)
	}
	if cb.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q", cb.Header.Get("Cache-Control"))
	}
	ex := g.exchange(loc.Query().Get("code"), g.verifier)
	if ex.Status != 200 || ex.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("exchange: %d %s", ex.Status, ex.Body)
	}
	var out loginOut
	ex.JSON(t, &out)
	me := g.client.Do("GET", "/v1/me", nil, bearer(out.AccessToken)...)
	if me.Status != 200 || !strings.Contains(string(me.Body), `"google"`) || !strings.Contains(string(me.Body), `"password"`) {
		t.Errorf("me should list both methods: %d %s", me.Status, me.Body)
	}
	// The code works once.
	if again := g.exchange(loc.Query().Get("code"), g.verifier); again.Status != http.StatusUnauthorized {
		t.Errorf("a login code is single use: %d", again.Status)
	}
}

func TestGoogleExchangeNeedsTheAppsVerifier(t *testing.T) {
	g := newGoogleEnv(t, true)
	g.linkGoogle(t, ownerToken(t, g), "sub-owner")
	loc := location(t, g.browse(t, g.startSignIn(t, fakeidp.Claims{Subject: "sub-owner", Email: "o@example.test", EmailVerified: true})))
	code := loc.Query().Get("code")
	if r := g.exchange(code, strings.Repeat("w", 43)); r.Status != http.StatusUnauthorized {
		t.Errorf("a wrong verifier: %d", r.Status)
	}
	if r := g.exchange(code, g.verifier); r.Status != http.StatusUnauthorized {
		t.Errorf("the failed attempt burned the code: %d", r.Status)
	}
	for name, body := range map[string]map[string]string{
		"missing verifier": {"code": "x"}, "missing code": {"code_verifier": strings.Repeat("v", 43)},
	} {
		if r := g.client.Do("POST", "/v1/auth/exchange", body); r.Status != http.StatusBadRequest {
			t.Errorf("%s: %d", name, r.Status)
		}
	}
}

func TestAnUnknownGoogleIdentityIsRefusedAndCreatesNothing(t *testing.T) {
	g := newGoogleEnv(t, true)
	var users int
	_ = g.pool.QueryRow(context.Background(), `SELECT count(*) FROM users`).Scan(&users)
	unknown := location(t, g.browse(t, g.startSignIn(t, fakeidp.Claims{Subject: "stranger", Email: "stranger@example.test", EmailVerified: true})))
	if unknown.Query().Get("error") != "sign_in_refused" || unknown.Query().Get("code") != "" {
		t.Errorf("unknown identity: %s", unknown)
	}
	// A verified email of an existing password-only account links it (the designed behaviour).
	// An unverified one must not, and must look the same as an unknown email.
	unverified := location(t, g.browse(t, g.startSignIn(t, fakeidp.Claims{Subject: "x", Email: "owner@example.test", EmailVerified: false})))
	if unverified.Query().Get("error") != "sign_in_refused" {
		t.Errorf("an unverified email must be refused like an unknown one: %s", unverified)
	}
	var after, links int
	_ = g.pool.QueryRow(context.Background(), `SELECT count(*) FROM users`).Scan(&after)
	_ = g.pool.QueryRow(context.Background(), `SELECT count(*) FROM oauth_identities`).Scan(&links)
	if after != users || links != 0 {
		t.Errorf("nothing may be created: users %d -> %d, identities %d", users, after, links)
	}
}

func TestAVerifiedEmailLinksAPasswordOnlyAccountOnFirstGoogleSignIn(t *testing.T) {
	g := newGoogleEnv(t, true)
	loc := location(t, g.browse(t, g.startSignIn(t, fakeidp.Claims{Subject: "first", Email: "Owner@Example.test", EmailVerified: true})))
	if loc.Query().Get("code") == "" {
		t.Fatalf("a verified email of an existing account signs in: %s", loc)
	}
	var n int
	_ = g.pool.QueryRow(context.Background(), `SELECT count(*) FROM oauth_identities WHERE subject = 'first'`).Scan(&n)
	if n != 1 {
		t.Errorf("the identity should now be linked, got %d", n)
	}
}

func TestProviderDenialAndForgedStatesAreHandled(t *testing.T) {
	g := newGoogleEnv(t, true)
	g.idp.SignInAs(fakeidp.Claims{Subject: "s", Email: "e@example.test", EmailVerified: true})
	authURL := g.startSignIn(t, fakeidp.Claims{Subject: "s", Email: "e@example.test", EmailVerified: true})
	u, _ := url.Parse(authURL)
	state := u.Query().Get("state")
	denied := location(t, g.client.Do("GET", "/v1/auth/google/callback?error=access_denied&state="+url.QueryEscape(state), nil))
	if denied.Query().Get("error") != "access_denied" {
		t.Errorf("provider denial: %s", denied)
	}
	if r := g.client.Do("GET", "/v1/auth/google/callback?error=access_denied&state="+url.QueryEscape(state), nil); r.Status != http.StatusBadRequest {
		t.Errorf("the state is single use: %d", r.Status)
	}
	for name, q := range map[string]string{"forged state": "state=forged&code=x", "no state": "code=x", "nothing": ""} {
		if r := g.client.Do("GET", "/v1/auth/google/callback?"+q, nil); r.Status != http.StatusBadRequest {
			t.Errorf("%s: %d, want 400 (no trusted redirect exists)", name, r.Status)
		}
	}
}

func TestStartRefusesAnUntrustedRedirectAndABadChallenge(t *testing.T) {
	g := newGoogleEnv(t, true)
	for name, body := range map[string]map[string]string{
		"redirect not allowed": {"redirect_uri": "https://evil.example/cb", "code_challenge": g.challenge()},
		"bad challenge":        {"redirect_uri": appRedirect, "code_challenge": "short"},
		"empty":                {},
	} {
		if r := g.client.Do("POST", "/v1/auth/google/start", body); r.Status != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, r.Status, r.Body)
		}
	}
	var n int
	_ = g.pool.QueryRow(context.Background(), `SELECT count(*) FROM oauth_flows`).Scan(&n)
	if n != 0 {
		t.Errorf("refused starts must store nothing, found %d", n)
	}
}

func TestGoogleIsOffWhenNotConfigured(t *testing.T) {
	g := newGoogleEnv(t, false)
	body := map[string]string{"redirect_uri": appRedirect, "code_challenge": g.challenge()}
	if r := g.client.Do("POST", "/v1/auth/google/start", body); r.Status != http.StatusNotFound {
		t.Errorf("start without configuration: %d", r.Status)
	}
	if r := g.client.Do("GET", "/v1/auth/google/callback?state=x&code=y", nil); r.Status != http.StatusNotFound {
		t.Errorf("callback without configuration: %d", r.Status)
	}
	// Password sign-in is unaffected.
	if r := login(t, g.authEnv, "owner@example.test", ownerPassword); r.Status != 200 {
		t.Errorf("password sign-in: %d", r.Status)
	}
}

func TestLinkAndUnlinkRules(t *testing.T) {
	g := newGoogleEnv(t, true)
	token := ownerToken(t, g)
	g.linkGoogle(t, token, "sub-owner")

	// Linking again is a conflict.
	again := g.client.Do("POST", "/v1/auth/google/link/start", map[string]string{"redirect_uri": appRedirect, "code_challenge": g.challenge(), "password": ownerPassword}, bearer(token)...)
	if again.Status != http.StatusConflict {
		t.Errorf("a second link start: %d %s", again.Status, again.Body)
	}
	// Link start needs a session.
	if r := g.client.Do("POST", "/v1/auth/google/link/start", map[string]string{"redirect_uri": appRedirect, "code_challenge": g.challenge()}); r.Status != 401 {
		t.Errorf("link start without a token: %d", r.Status)
	}
	// An account with a password may unlink.
	if r := g.client.Do("DELETE", "/v1/auth/google", nil, bearer(token)...); r.Status != http.StatusNoContent {
		t.Fatalf("unlink: %d %s", r.Status, r.Body)
	}
	me := g.client.Do("GET", "/v1/me", nil, bearer(token)...)
	if strings.Contains(string(me.Body), `"google"`) {
		t.Errorf("google must be gone from methods: %s", me.Body)
	}

	// A Google-only account cannot remove its only way in.
	var gid string
	if err := g.pool.QueryRow(context.Background(), `INSERT INTO users (email) VALUES ('g@example.test') RETURNING id::text`).Scan(&gid); err != nil {
		t.Fatal(err)
	}
	if err := auth.NewPGAccounts(g.pool).LinkIdentity(context.Background(), gid, "google", "sub-g", "g@example.test"); err != nil {
		t.Fatal(err)
	}
	loc := location(t, g.browse(t, g.startSignIn(t, fakeidp.Claims{Subject: "sub-g", Email: "g@example.test", EmailVerified: true})))
	var out loginOut
	g.exchange(loc.Query().Get("code"), g.verifier).JSON(t, &out)
	if r := g.client.Do("DELETE", "/v1/auth/google", nil, bearer(out.AccessToken)...); r.Status != http.StatusConflict {
		t.Errorf("unlinking the only method: %d %s", r.Status, r.Body)
	}
}

func TestPublicGoogleEndpointsAreRateLimitedPerAddress(t *testing.T) {
	g := newGoogleEnv(t, true)
	body := map[string]string{"redirect_uri": appRedirect, "code_challenge": g.challenge()}
	limited := 0
	for i := 0; i < 25; i++ {
		resp := g.client.Do("POST", "/v1/auth/google/start", body)
		if resp.Status == http.StatusTooManyRequests {
			limited++
			if resp.Header.Get("Retry-After") == "" {
				t.Error("429 needs Retry-After")
			}
		}
	}
	if limited != 5 {
		t.Errorf("%d of 25 starts were limited, want 5 (budget 20 per minute)", limited)
	}
	other := *g.client
	other.RemoteAddr = "203.0.113.9:1"
	if r := other.Do("POST", "/v1/auth/google/start", body); r.Status != 200 {
		t.Errorf("another address has its own budget: %d", r.Status)
	}
}

func TestLinkingAnIdentityOfAnotherAccountIsRefusedAtCompletion(t *testing.T) {
	g := newGoogleEnv(t, true)
	otherID := addUser(t, g.pool, "other@example.test", "", ownerPassword, false)
	if err := auth.NewPGAccounts(g.pool).LinkIdentity(context.Background(), otherID, "google", "sub-taken", "other@example.test"); err != nil {
		t.Fatal(err)
	}
	token := ownerToken(t, g)
	g.idp.SignInAs(fakeidp.Claims{Subject: "sub-taken", Email: "x@example.test", EmailVerified: true})
	resp := g.client.Do("POST", "/v1/auth/google/link/start", map[string]string{"redirect_uri": appRedirect, "code_challenge": g.challenge(), "password": ownerPassword}, bearer(token)...)
	var out struct {
		URL string `json:"authorization_url"`
	}
	resp.JSON(t, &out)
	code := location(t, g.browse(t, out.URL)).Query().Get("link_code")
	done := g.client.Do("POST", "/v1/auth/google/link/complete", map[string]string{"code": code, "code_verifier": g.verifier}, bearer(token)...)
	if done.Status != http.StatusConflict {
		t.Errorf("an identity of another account: %d %s", done.Status, done.Body)
	}
}

// The attack found in review: the attacker starts a link and gives the Google URL to a victim.
func TestAStrangerWhoApprovesGoogleCannotAttachTheirIdentityToSomeoneElsesAccount(t *testing.T) {
	g := newGoogleEnv(t, true)
	attackerToken := ownerToken(t, g) // the attacker's account
	victimID := addUser(t, g.pool, "victim@example.test", "", ownerPassword, false)
	var victim loginOut
	login(t, g.authEnv, "victim@example.test", ownerPassword).JSON(t, &victim)
	_ = victimID

	g.idp.SignInAs(fakeidp.Claims{Subject: "victim-google-sub", Email: "victim@example.test", EmailVerified: true})
	start := g.client.Do("POST", "/v1/auth/google/link/start", map[string]string{"redirect_uri": appRedirect, "code_challenge": g.challenge(), "password": ownerPassword}, bearer(attackerToken)...)
	var out struct {
		URL string `json:"authorization_url"`
	}
	start.JSON(t, &out)
	// The victim approves; the callback lands in the victim's browser and the code goes to the victim's device.
	code := location(t, g.browse(t, out.URL)).Query().Get("link_code")

	// The victim's own app cannot complete it (it holds a different PKCE verifier and a different user).
	if r := g.client.Do("POST", "/v1/auth/google/link/complete", map[string]string{"code": code, "code_verifier": strings.Repeat("z", 43)}, bearer(victim.AccessToken)...); r.Status != http.StatusBadRequest {
		t.Errorf("the victim's session must not complete it: %d", r.Status)
	}
	// Nor can the attacker without the code's PKCE verifier... and the code is spent anyway.
	if r := g.client.Do("POST", "/v1/auth/google/link/complete", map[string]string{"code": code, "code_verifier": g.verifier}, bearer(attackerToken)...); r.Status != http.StatusBadRequest {
		t.Errorf("a code that already failed once is spent: %d", r.Status)
	}
	var n int
	_ = g.pool.QueryRow(context.Background(), `SELECT count(*) FROM oauth_identities`).Scan(&n)
	if n != 0 {
		t.Errorf("no identity may be linked by this attack, found %d", n)
	}
	// And the victim signing in with Google still cannot become the attacker.
	loc := location(t, g.browse(t, g.startSignIn(t, fakeidp.Claims{Subject: "victim-google-sub", Email: "victim@example.test", EmailVerified: true})))
	var signed loginOut
	g.exchange(loc.Query().Get("code"), g.verifier).JSON(t, &signed)
	if signed.User.Email != "victim@example.test" {
		t.Errorf("the victim must sign in as themselves, got %s", signed.User.Email)
	}
}

func TestLinkCompleteRules(t *testing.T) {
	g := newGoogleEnv(t, true)
	token := ownerToken(t, g)
	for name, body := range map[string]map[string]string{
		"missing code":     {"code_verifier": strings.Repeat("v", 43)},
		"missing verifier": {"code": "x"},
		"unknown code":     {"code": "never-issued", "code_verifier": strings.Repeat("v", 43)},
	} {
		want := http.StatusBadRequest
		if r := g.client.Do("POST", "/v1/auth/google/link/complete", body, bearer(token)...); r.Status != want {
			t.Errorf("%s: %d %s", name, r.Status, r.Body)
		}
	}
	if r := g.client.Do("POST", "/v1/auth/google/link/complete", map[string]string{"code": "x", "code_verifier": strings.Repeat("v", 43)}); r.Status != http.StatusUnauthorized {
		t.Errorf("without a session: %d", r.Status)
	}
	// A login code does not complete a link.
	g.linkGoogle(t, token, "sub-owner")
	loc := location(t, g.browse(t, g.startSignIn(t, fakeidp.Claims{Subject: "sub-owner", Email: "o@example.test", EmailVerified: true})))
	if r := g.client.Do("POST", "/v1/auth/google/link/complete", map[string]string{"code": loc.Query().Get("code"), "code_verifier": g.verifier}, bearer(token)...); r.Status != http.StatusBadRequest {
		t.Errorf("a login code must not complete a link: %d", r.Status)
	}
}

func TestTheCallbackSetsNoReferrerPolicy(t *testing.T) {
	g := newGoogleEnv(t, true)
	cb := g.browse(t, g.startSignIn(t, fakeidp.Claims{Subject: "x", Email: "nobody@example.test", EmailVerified: true}))
	if cb.Header.Get("Referrer-Policy") != "no-referrer" || cb.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("callback headers: %v", cb.Header)
	}
}

// RI24: a stolen session token alone cannot start a link; the account's password is asked again,
// wrong guesses count in the throttle, and the answer never looks like an ended session.
func TestLinkingGoogleNeedsTheAccountPassword(t *testing.T) {
	g := newGoogleEnv(t, true)
	token := ownerToken(t, g)
	start := func(body map[string]string) apitest.Response {
		body["redirect_uri"] = appRedirect
		body["code_challenge"] = g.challenge()
		return g.client.Do("POST", "/v1/auth/google/link/start", body, bearer(token)...)
	}
	var eb struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if r := start(map[string]string{}); r.Status != 400 {
		t.Errorf("no password: %d", r.Status)
	}
	for i := 0; i < 5; i++ {
		r := start(map[string]string{"password": "not the password"})
		r.JSON(t, &eb)
		if r.Status != 400 || eb.Error.Code != "validation_failed" {
			t.Fatalf("wrong password %d: %d %s", i+1, r.Status, eb.Error.Code)
		}
	}
	// After five wrong guesses the link is locked, even with the right password.
	r := start(map[string]string{"password": ownerPassword})
	r.JSON(t, &eb)
	if r.Status != 429 || eb.Error.Code != "rate_limited" || r.Header.Get("Retry-After") == "" {
		t.Fatalf("after five wrong guesses: %d %s", r.Status, eb.Error.Code)
	}
	// The session itself still works: a wrong password never ended it.
	if r := g.client.Do("GET", "/v1/me", nil, bearer(token)...); r.Status != 200 {
		t.Errorf("me after the guesses: %d", r.Status)
	}
	var flows int
	_ = g.pool.QueryRow(context.Background(), `SELECT count(*) FROM oauth_flows`).Scan(&flows)
	if flows != 0 {
		t.Errorf("%d link flows were started without the password", flows)
	}
	// Later (the lock has passed) the right password starts the link.
	*g.clock = g.clock.Add(16 * time.Minute)
	if r := start(map[string]string{"password": ownerPassword}); r.Status != 200 {
		t.Errorf("right password after the lock: %d %s", r.Status, r.Body)
	}
}

// A Google sign-in ends like a password sign-in: the exchange answers the LoginResponse (the token
// pair and the user), not cacheable, and both tokens work.
func TestExchangeReturnsPair(t *testing.T) {
	g := newGoogleEnv(t, true)
	g.linkGoogle(t, ownerToken(t, g), "sub-owner")
	loc := location(t, g.browse(t, g.startSignIn(t, fakeidp.Claims{Subject: "sub-owner", Email: "o@example.test", EmailVerified: true})))
	before := time.Now().UTC()
	ex := g.exchange(loc.Query().Get("code"), g.verifier)
	if ex.Status != http.StatusOK || ex.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("exchange: %d %s (Cache-Control %q)", ex.Status, ex.Body, ex.Header.Get("Cache-Control"))
	}
	var fields map[string]json.RawMessage
	ex.JSON(t, &fields)
	var keys []string
	for k := range fields {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	if got := strings.Join(keys, ","); got != "access_expires_at,access_token,refresh_expires_at,refresh_token,user" {
		t.Fatalf("the exchange answer has the fields %s: %s", got, ex.Body)
	}
	var out loginOut
	ex.JSON(t, &out)
	if strings.Count(out.AccessToken, ".") != 2 || !strings.HasPrefix(out.RefreshToken, "nr_") {
		t.Fatalf("want a JWT and an nr_ refresh token: %s", ex.Body)
	}
	if out.User.Email != "owner@example.test" || out.User.ID == "" || out.User.Username == nil || *out.User.Username != "boss" {
		t.Errorf("user: %+v", out.User)
	}
	accessExp, err1 := time.Parse(time.RFC3339Nano, out.AccessExpiresAt)
	refreshExp, err2 := time.Parse(time.RFC3339Nano, out.RefreshExpiresAt)
	if err1 != nil || err2 != nil || !strings.HasSuffix(out.AccessExpiresAt, "Z") || !strings.HasSuffix(out.RefreshExpiresAt, "Z") {
		t.Fatalf("times must be RFC 3339 UTC with Z: %s", ex.Body)
	}
	if d := accessExp.Sub(before); d < auth.AccessLifetime-5*time.Second || d > auth.AccessLifetime+5*time.Second {
		t.Errorf("access_expires_at is %v after the exchange, want 15 minutes", d)
	}
	if d := refreshExp.Sub(before); d < auth.RefreshLifetime-time.Minute || d > auth.RefreshLifetime+time.Minute {
		t.Errorf("refresh_expires_at is %v after the exchange, want 90 days", d)
	}

	if me := g.client.Do("GET", "/v1/me", nil, bearer(out.AccessToken)...); me.Status != http.StatusOK || !strings.Contains(string(me.Body), `"owner@example.test"`) {
		t.Fatalf("the access token must sign in: %d %s", me.Status, me.Body)
	}
	r := refresh(t, g.authEnv, out.RefreshToken)
	var next pairOut
	r.JSON(t, &next)
	if r.Status != http.StatusOK || next.RefreshToken == out.RefreshToken || next.AccessToken == "" {
		t.Fatalf("the refresh token must rotate: %d %s", r.Status, r.Body)
	}
	if me := g.client.Do("GET", "/v1/me", nil, bearer(next.AccessToken)...); me.Status != http.StatusOK {
		t.Fatalf("the refreshed access token: %d", me.Status)
	}
	// It is a session like any other: signing out ends both tokens.
	if lo := g.client.Do("POST", "/v1/auth/logout", nil, bearer(next.AccessToken)...); lo.Status != http.StatusNoContent {
		t.Fatalf("logout: %d", lo.Status)
	}
	if r := refresh(t, g.authEnv, next.RefreshToken); r.Status != http.StatusUnauthorized {
		t.Errorf("refresh after logout: %d, want 401", r.Status)
	}
	if me := g.client.Do("GET", "/v1/me", nil, bearer(next.AccessToken)...); me.Status != http.StatusUnauthorized {
		t.Errorf("access after logout: %d, want 401", me.Status)
	}
}
