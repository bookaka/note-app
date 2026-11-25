package oauth

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"strings"

	"note/api/internal/auth"
)

// Provider is a way to sign in on the consent page besides the password, for example Google. The
// person is sent to the provider, comes back to /oauth/authorize/{id}/callback with a one-time code,
// and the code is traded for the account's id with the PKCE verifier only this server can compute.
// Adding another provider means implementing this and passing it in Server.Providers.
type Provider interface {
	// ID is the short name used in URLs ("google").
	ID() string
	// Label is the name shown on the button.
	Label() string
	// Start begins a sign-in that ends at redirectURI and returns the address to send the person to.
	Start(ctx context.Context, redirectURI, challenge string) (string, error)
	// Exchange trades the code that came back for the id of an existing account.
	Exchange(ctx context.Context, code, verifier string) (userID string, err error)
}

// googleFlow is the part of auth.GoogleFlow the provider uses.
type googleFlow interface {
	Start(ctx context.Context, redirectURI, appChallenge string) (string, error)
	Exchange(ctx context.Context, loginCode, verifier string) (string, error)
}

// GoogleProvider signs in with the Google flow the app already uses (internal/auth). The operator
// must list {PUBLIC_BASE_URL}/oauth/authorize/google/callback in OAUTH_ALLOWED_REDIRECTS; the
// redirect registered with Google stays /v1/auth/google/callback.
type GoogleProvider struct {
	// Flow gets the Google flow when first needed (auth.LazyGoogle).
	Flow func(ctx context.Context) (*auth.GoogleFlow, error)
}

func (GoogleProvider) ID() string    { return "google" }
func (GoogleProvider) Label() string { return "Google" }

func (g GoogleProvider) flow(ctx context.Context) (googleFlow, error) {
	f, err := g.Flow(ctx)
	if err != nil {
		return nil, err
	}
	return f, nil
}

func (g GoogleProvider) Start(ctx context.Context, redirectURI, challenge string) (string, error) {
	f, err := g.flow(ctx)
	if err != nil {
		return "", err
	}
	return f.Start(ctx, redirectURI, challenge)
}

func (g GoogleProvider) Exchange(ctx context.Context, code, verifier string) (string, error) {
	f, err := g.flow(ctx)
	if err != nil {
		return "", err
	}
	return f.Exchange(ctx, code, verifier)
}

// CallbackURL is where a provider sends the person back to.
func (s *Server) callbackURL(p Provider) string {
	return s.cfg.BaseURL + "/oauth/authorize/" + p.ID() + "/callback"
}

// verifierFor is the PKCE verifier of one authorization request's provider sign-in. It is computed
// from the request's secret with a key only this server has, so nothing needs storing and nobody
// else can finish the sign-in.
func (s *Server) verifierFor(requestSecret string) string {
	m := hmac.New(sha256.New, s.accessKey)
	m.Write([]byte("provider-pkce:" + requestSecret))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

func (s *Server) provider(id string) Provider {
	for _, p := range s.providers {
		if p.ID() == id {
			return p
		}
	}
	return nil
}

func providerRows(ps []Provider) []providerRow {
	out := make([]providerRow, len(ps))
	for i, p := range ps {
		out[i] = providerRow{ID: p.ID(), Label: p.Label()}
	}
	return out
}

func (s *Server) cookieName(p Provider) string { return "oauth_" + p.ID() }

// providerStart sends the person to the provider. The request's secret goes in a cookie that only
// the callback reads, so the callback knows which request it belongs to.
func (s *Server) providerStart(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxForm)
	p := s.provider(r.PathValue("provider"))
	if p == nil {
		http.NotFound(w, r)
		return
	}
	req, _, lang, ok := s.loadRequest(w, r)
	if !ok {
		return
	}
	secret := r.PostForm.Get("request")
	sum := sha256.Sum256([]byte(s.verifierFor(secret)))
	target, err := p.Start(r.Context(), s.callbackURL(p), base64.RawURLEncoding.EncodeToString(sum[:]))
	if err != nil {
		s.log.Warn("oauth provider start failed", "provider", p.ID())
		s.page(w, http.StatusServiceUnavailable, lang, "loginPage", pageData{
			Request: secret, ClientName: s.clientName(r, req.ClientID), Returns: returnsOf(req.RedirectURI),
			Message: msg(lang, "providerDown"), Providers: providerRows(s.providers),
		})
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name: s.cookieName(p), Value: secret, Path: "/oauth/authorize/" + p.ID(), MaxAge: int(RequestLifetime.Seconds()),
		HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: strings.HasPrefix(s.cfg.BaseURL, "https://"),
	})
	http.Redirect(w, r, target, http.StatusSeeOther)
}

// providerCallback finishes the provider sign-in and shows the consent step.
func (s *Server) providerCallback(w http.ResponseWriter, r *http.Request) {
	lang := pageLang(r)
	p := s.provider(r.PathValue("provider"))
	if p == nil {
		http.NotFound(w, r)
		return
	}
	cookie, err := r.Cookie(s.cookieName(p))
	if err != nil || cookie.Value == "" {
		s.page(w, http.StatusBadRequest, lang, "errorPage", pageData{Message: msg(lang, "expired")})
		return
	}
	// the cookie is single use
	http.SetCookie(w, &http.Cookie{Name: s.cookieName(p), Value: "", Path: "/oauth/authorize/" + p.ID(), MaxAge: -1, HttpOnly: true})
	hash := hashOf(cookie.Value)
	req, err := s.store.Request(r.Context(), hash, s.now())
	if err != nil {
		s.page(w, http.StatusBadRequest, lang, "errorPage", pageData{Message: msg(lang, "expired")})
		return
	}
	name := s.clientName(r, req.ClientID)
	again := func(status int, key string) {
		s.page(w, status, lang, "loginPage", pageData{
			Request: cookie.Value, ClientName: name, Returns: returnsOf(req.RedirectURI),
			Message: msg(lang, key), Providers: providerRows(s.providers),
		})
	}
	code := r.URL.Query().Get("code")
	if r.URL.Query().Get("error") != "" || code == "" {
		again(http.StatusUnauthorized, "providerRefused")
		return
	}
	userID, err := p.Exchange(r.Context(), code, s.verifierFor(cookie.Value))
	if err != nil || userID == "" {
		again(http.StatusUnauthorized, "providerRefused")
		return
	}
	u, err := s.accounts.FindByID(r.Context(), userID)
	if err != nil || u == nil {
		again(http.StatusUnauthorized, "providerRefused")
		return
	}
	if err := s.store.SetRequestUser(r.Context(), hash, u.ID); err != nil {
		s.fail(w, "provider", err)
		return
	}
	s.page(w, http.StatusOK, lang, "consentPage", pageData{
		Request: cookie.Value, ClientName: name, Returns: returnsOf(req.RedirectURI), Email: u.Email, Scopes: scopeRows(lang, req.Scope),
	})
}
