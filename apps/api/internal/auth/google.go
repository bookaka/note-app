package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

var httpClient = &http.Client{Timeout: 10 * time.Second}

const (
	codeKindLogin  = "login"
	codeKindLink   = "link"
	googleProvider = "google"
	flowTTL        = 10 * time.Minute
	loginCodeTTL   = 60 * time.Second
)

// GoogleConfig configures the link-only Google sign-in.
type GoogleConfig struct {
	Issuer           string // "https://accounts.google.com" in production
	ClientID         string
	ClientSecret     string // from the environment only
	CallbackURL      string // the server's own /v1/auth/google/callback URL
	AllowedRedirects []string
	// SignUp, when set, creates an account for a verified Google email that has none yet (the
	// server's sign-up is open) and links the Google identity to it. Nil keeps Google sign-in for
	// existing accounts only. It returns ErrAccountExists when the email took an account meanwhile.
	SignUp func(ctx context.Context, email, subject string) (*User, error)
}

// GoogleFlow signs in an account with Google. It creates one only when SignUp is set, for a
// verified email that has no account yet.
//
// The app starts the flow (sending its own PKCE challenge), opens the returned URL in the system
// browser, and Google redirects to the server's callback. The callback checks state, nonce,
// issuer, audience and expiry, then maps the Google identity to an account: by the linked
// subject, or by a verified email when the account has no Google identity yet. It hands the app a
// one-time code that only the holder of the PKCE verifier can exchange.
type GoogleFlow struct {
	cfg      GoogleConfig
	oauth    oauth2.Config
	verifier *oidc.IDTokenVerifier
	dir      Directory
	store    FlowStore
	now      func() time.Time
}

// NewGoogleFlow discovers the provider's keys and endpoints.
func NewGoogleFlow(ctx context.Context, cfg GoogleConfig, dir Directory, store FlowStore) (*GoogleFlow, error) {
	if cfg.ClientID == "" || cfg.ClientSecret == "" {
		return nil, errors.New("auth: Google client id and secret are required")
	}
	provider, err := oidc.NewProvider(oidc.ClientContext(ctx, httpClient), cfg.Issuer)
	if err != nil {
		return nil, errors.New("auth: cannot reach the OpenID provider")
	}
	return &GoogleFlow{
		cfg: cfg,
		oauth: oauth2.Config{
			ClientID:     cfg.ClientID,
			ClientSecret: cfg.ClientSecret,
			RedirectURL:  cfg.CallbackURL,
			Endpoint:     provider.Endpoint(),
			Scopes:       []string{oidc.ScopeOpenID, "email"},
		},
		verifier: provider.Verifier(&oidc.Config{ClientID: cfg.ClientID}),
		dir:      dir,
		store:    store,
		now:      time.Now,
	}, nil
}

func sum(s string) []byte {
	h := sha256.Sum256([]byte(s))
	return h[:]
}

func randomToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func validChallenge(c string) bool {
	if len(c) != 43 { // S256 challenge: base64url of 32 bytes, no padding
		return false
	}
	_, err := base64.RawURLEncoding.DecodeString(c)
	return err == nil
}

// Start validates the redirect and the app's challenge, stores the flow and returns the Google URL.
// It begins a sign-in for an existing account.
func (g *GoogleFlow) Start(ctx context.Context, redirectURI, appChallenge string) (string, error) {
	return g.start(ctx, redirectURI, appChallenge, "")
}

// StartLink begins linking Google to the account of a signed-in user.
func (g *GoogleFlow) StartLink(ctx context.Context, userID, redirectURI, appChallenge string) (string, error) {
	if userID == "" {
		return "", errors.New("auth: a link flow needs the signed-in user")
	}
	return g.start(ctx, redirectURI, appChallenge, userID)
}

func (g *GoogleFlow) start(ctx context.Context, redirectURI, appChallenge, linkUserID string) (string, error) {
	if !slices.Contains(g.cfg.AllowedRedirects, redirectURI) {
		return "", errors.New("auth: redirect_uri is not allowed")
	}
	if !validChallenge(appChallenge) {
		return "", errors.New("auth: code_challenge must be an S256 challenge")
	}
	state, err := randomToken()
	if err != nil {
		return "", err
	}
	nonce, err := randomToken()
	if err != nil {
		return "", err
	}
	serverVerifier := oauth2.GenerateVerifier()
	if err := g.store.SaveFlow(ctx, FlowRecord{
		StateHash: sum(state), NonceHash: sum(nonce), ServerVerifier: serverVerifier,
		AppChallenge: appChallenge, RedirectURI: redirectURI, LinkUserID: linkUserID,
		ExpiresAt: g.now().Add(flowTTL),
	}); err != nil {
		return "", err
	}
	return g.oauth.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(serverVerifier)), nil
}

type idClaims struct {
	Subject       string `json:"sub"`
	Email         string `json:"email"`
	EmailVerified bool   `json:"email_verified"`
	Nonce         string `json:"nonce"`
}

// Short error codes the app receives in the redirect. They say nothing about why: whether an
// account exists, or which check failed, is not revealed.
const (
	ErrCodeSignInRefused = "sign_in_refused"
	ErrCodeLinkRefused   = "link_refused"
	ErrCodeFailed        = "sign_in_failed"
	ErrCodeDenied        = "access_denied"
)

// Callback finishes the flow after Google redirected the browser back. It returns the URL to send
// the browser to. When the flow is known the URL is always set: on success it carries a one-time
// code (sign-in) or linked=1 (link); on failure it carries error=<short code> and err says why
// (for logs and tests only, never shown). When the state is unknown there is no trusted redirect:
// the URL is empty and err is ErrBadState. On any failure nothing is created.
func (g *GoogleFlow) Callback(ctx context.Context, state, code string) (string, error) {
	flow, err := g.takeFlow(ctx, state)
	if err != nil {
		return "", err
	}
	query, err := g.complete(ctx, flow, code)
	if err != nil {
		return redirectWith(flow.RedirectURI, "error", errorCode(flow, err)), err
	}
	return redirectWith(flow.RedirectURI, query[0], query[1]), nil
}

// ProviderError handles Google redirecting back with error=... (for example access_denied): the
// flow is consumed and the app is sent back with a short error code.
func (g *GoogleFlow) ProviderError(ctx context.Context, state string) (string, error) {
	flow, err := g.takeFlow(ctx, state)
	if err != nil {
		return "", err
	}
	return redirectWith(flow.RedirectURI, "error", ErrCodeDenied), nil
}

func (g *GoogleFlow) takeFlow(ctx context.Context, state string) (FlowRecord, error) {
	if state == "" {
		return FlowRecord{}, ErrBadState
	}
	flow, err := g.store.TakeFlow(ctx, sum(state)) // single use, also on every failure below
	if err != nil || g.now().After(flow.ExpiresAt) {
		return FlowRecord{}, ErrBadState
	}
	return flow, nil
}

func errorCode(flow FlowRecord, err error) string {
	switch {
	case errors.Is(err, ErrUnknownIdentity) && flow.LinkUserID == "":
		return ErrCodeSignInRefused
	case errors.Is(err, ErrIdentityTaken), errors.Is(err, ErrAlreadyLinked):
		if flow.LinkUserID == "" {
			return ErrCodeSignInRefused // a race in the sign-in path must not look different
		}
		return ErrCodeLinkRefused
	default:
		return ErrCodeFailed
	}
}

func redirectWith(redirectURI, key, value string) string {
	target, err := url.Parse(redirectURI)
	if err != nil {
		return ""
	}
	q := target.Query()
	q.Set(key, value)
	target.RawQuery = q.Encode()
	return target.String()
}

// complete verifies the provider's answer and either links the identity or mints a login code. It
// returns the (key, value) to put in the redirect.
func (g *GoogleFlow) complete(ctx context.Context, flow FlowRecord, code string) ([2]string, error) {
	var none [2]string
	if code == "" {
		return none, errors.New("auth: no authorization code")
	}
	ctx = oidc.ClientContext(ctx, httpClient) // bounded provider calls
	token, err := g.oauth.Exchange(ctx, code, oauth2.VerifierOption(flow.ServerVerifier))
	if err != nil {
		return none, errors.New("auth: the provider refused the code")
	}
	rawID, _ := token.Extra("id_token").(string)
	if rawID == "" {
		return none, errors.New("auth: no ID token")
	}
	idToken, err := g.verifier.Verify(ctx, rawID) // signature, issuer, audience, expiry
	if err != nil {
		return none, errors.New("auth: the ID token is not valid")
	}
	var claims idClaims
	if err := idToken.Claims(&claims); err != nil || claims.Subject == "" {
		return none, errors.New("auth: unreadable ID token claims")
	}
	if subtle.ConstantTimeCompare(sum(claims.Nonce), flow.NonceHash) != 1 {
		return none, errors.New("auth: nonce mismatch")
	}
	// The provider's access and refresh tokens are not kept: only the identity claims are used.

	if flow.LinkUserID != "" {
		// The callback is a public URL opened by whoever approves the Google prompt, which may not
		// be the person who started the flow (an attacker can hand a victim the Google URL). So it
		// does not link anything: it parks what Google proved in a one-time link code, and only the
		// signed-in session that started the flow, with its PKCE verifier, can complete the link.
		linkCode, err := randomToken()
		if err != nil {
			return none, err
		}
		if err := g.store.SaveCode(ctx, CodeRecord{
			CodeHash: sum(linkCode), UserID: flow.LinkUserID, AppChallenge: flow.AppChallenge,
			Kind: codeKindLink, Subject: claims.Subject, Email: claims.Email,
			ExpiresAt: g.now().Add(loginCodeTTL),
		}); err != nil {
			return none, err
		}
		return [2]string{"link_code", linkCode}, nil
	}

	user, err := g.resolve(ctx, claims)
	if err != nil {
		return none, err
	}
	loginCode, err := randomToken()
	if err != nil {
		return none, err
	}
	if err := g.store.SaveCode(ctx, CodeRecord{
		CodeHash: sum(loginCode), UserID: user.ID, AppChallenge: flow.AppChallenge,
		ExpiresAt: g.now().Add(loginCodeTTL),
	}); err != nil {
		return none, err
	}
	return [2]string{"code", loginCode}, nil
}

// resolve maps verified Google claims to an existing account, or refuses.
func (g *GoogleFlow) resolve(ctx context.Context, c idClaims) (*User, error) {
	// 1. A linked subject always wins, whatever email Google reports now.
	if u, err := g.dir.FindByIdentity(ctx, googleProvider, c.Subject); err == nil {
		return u, nil
	} else if !errors.Is(err, ErrUserNotFound) {
		return nil, err
	}
	// 2. Otherwise only a VERIFIED email may select an account.
	if !c.EmailVerified || c.Email == "" {
		return nil, ErrUnknownIdentity
	}
	u, err := g.dir.FindByEmail(ctx, c.Email)
	if errors.Is(err, ErrUserNotFound) {
		// 2b. A verified email with no account: a new account, when the server takes sign-ups.
		if g.cfg.SignUp == nil || !ValidEmail(c.Email) {
			return nil, ErrUnknownIdentity
		}
		u, err := g.cfg.SignUp(ctx, c.Email, c.Subject)
		if errors.Is(err, ErrAccountExists) || errors.Is(err, ErrIdentityTaken) {
			return nil, ErrUnknownIdentity // a concurrent sign-up won; the next try links or signs in
		}
		return u, err
	} else if err != nil {
		return nil, err
	}
	// 3. An account that already has a Google identity is not open to a different Google account.
	linked, err := g.dir.HasIdentity(ctx, u.ID, googleProvider)
	if err != nil {
		return nil, err
	}
	if linked {
		return nil, ErrUnknownIdentity
	}
	if err := g.dir.LinkIdentity(ctx, u.ID, googleProvider, c.Subject, c.Email); err != nil {
		return nil, err
	}
	return u, nil
}

// / validVerifier checks the RFC 7636 shape: 43 to 128 unreserved characters.
func validVerifier(v string) bool {
	if len(v) < 43 || len(v) > 128 {
		return false
	}
	for _, c := range v {
		ok := c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' ||
			c == '-' || c == '.' || c == '_' || c == '~'
		if !ok {
			return false
		}
	}
	return true
}

// Exchange trades a one-time login code plus the app's PKCE verifier for the user id.
func (g *GoogleFlow) Exchange(ctx context.Context, loginCode, verifier string) (string, error) {
	return ExchangeLoginCode(ctx, g.store, g.now, loginCode, verifier)
}

// ExchangeLoginCode needs no provider access, so exchanging a code still works when Google is
// unreachable. The code is consumed even when the verifier is wrong, so a guessed verifier gets
// one try.
func ExchangeLoginCode(ctx context.Context, store FlowStore, now func() time.Time, loginCode, verifier string) (string, error) {
	rec, err := store.TakeCode(ctx, sum(loginCode))
	if err != nil {
		return "", ErrBadCode
	}
	if now().After(rec.ExpiresAt) || (rec.Kind != "" && rec.Kind != codeKindLogin) {
		return "", ErrBadCode // a link code never signs anyone in
	}
	if !validVerifier(verifier) || subtle.ConstantTimeCompare([]byte(S256(verifier)), []byte(rec.AppChallenge)) != 1 {
		return "", ErrBadCode
	}
	return rec.UserID, nil
}

// ErrGoogleNotConfigured means no Google client id and secret were set.
var ErrGoogleNotConfigured = errors.New("auth: Google sign-in is not configured")

// LazyGoogle returns a function that builds the GoogleFlow on first use (it needs to reach the
// provider's discovery document), so the server starts even when Google is unreachable. Only one
// discovery runs at a time and other callers wait for its result (or give up with their own
// context); a failure is remembered for a few seconds so an outage does not queue every request
// behind a slow network call.
func LazyGoogle(cfg GoogleConfig, dir Directory, store FlowStore) func(ctx context.Context) (*GoogleFlow, error) {
	var mu sync.Mutex
	var flow *GoogleFlow
	var failedAt time.Time
	var failure error
	var inflight chan struct{}
	return func(ctx context.Context) (*GoogleFlow, error) {
		if cfg.ClientID == "" || cfg.ClientSecret == "" {
			return nil, ErrGoogleNotConfigured
		}
		for {
			mu.Lock()
			if flow != nil {
				f := flow
				mu.Unlock()
				return f, nil
			}
			if failure != nil && time.Since(failedAt) < lazyFailureMemory {
				err := failure
				mu.Unlock()
				return nil, err
			}
			if inflight == nil {
				inflight = make(chan struct{})
				done := inflight
				mu.Unlock()
				// This caller does the discovery with its own, bounded context.
				f, err := NewGoogleFlow(ctx, cfg, dir, store)
				mu.Lock()
				if err != nil {
					failure, failedAt = err, time.Now()
				} else {
					flow, failure = f, nil
				}
				inflight = nil
				mu.Unlock()
				close(done)
				return f, err
			}
			wait := inflight
			mu.Unlock()
			select {
			case <-wait:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
	}
}

const lazyFailureMemory = 5 * time.Second

// CompleteLink finishes a Google link. userID is the signed-in user making the request. The code
// must have been issued for that same user, and the PKCE verifier must match the challenge the app
// sent when it started the flow, so only the session that started the flow can finish it. The code
// is consumed even when a check fails.
func CompleteLink(ctx context.Context, store FlowStore, dir Directory, now func() time.Time, userID, linkCode, verifier string) error {
	rec, err := store.TakeCode(ctx, sum(linkCode))
	if err != nil {
		return ErrBadCode
	}
	if now().After(rec.ExpiresAt) || rec.Kind != codeKindLink || rec.UserID != strings.ToLower(userID) ||
		!validVerifier(verifier) || subtle.ConstantTimeCompare([]byte(S256(verifier)), []byte(rec.AppChallenge)) != 1 {
		return ErrBadCode
	}
	return dir.LinkIdentity(ctx, rec.UserID, googleProvider, rec.Subject, rec.Email)
}
