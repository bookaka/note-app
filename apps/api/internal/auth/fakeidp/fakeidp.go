// Package fakeidp is a small OpenID Connect provider for tests. It signs real RS256 ID tokens,
// publishes a JWKS and a discovery document, enforces PKCE when the client sent a challenge,
// and lets a test choose (or corrupt) the claims of the next sign-in. It is test support only.
package fakeidp

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

// Claims describes the next sign-in. Zero values mean "behave correctly".
type Claims struct {
	Subject       string
	Email         string
	EmailVerified bool
	// Corruptions, each for one negative test.
	IssuerOverride   string // wrong "iss"
	AudienceOverride string // wrong "aud"
	NonceOverride    string // wrong "nonce"
	StateOverride    string // wrong "state" echoed to the callback
	Expired          bool   // "exp" in the past
}

type pending struct {
	claims    Claims
	nonce     string
	challenge string
	redirect  string
	clientID  string
}

// IDP is a running fake provider.
type IDP struct {
	Server       *httptest.Server
	ClientID     string
	ClientSecret string

	key  *rsa.PrivateKey
	mu   sync.Mutex
	next Claims
	// codes by authorization code
	codes map[string]pending
}

// New starts a provider and stops it when the test ends.
func New(t testing.TB) *IDP {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	idp := &IDP{
		ClientID:     "test-client-id",
		ClientSecret: "test-client-secret-value",
		key:          key,
		codes:        map[string]pending{},
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", idp.discovery)
	mux.HandleFunc("/jwks", idp.jwks)
	mux.HandleFunc("/authorize", idp.authorize)
	mux.HandleFunc("/token", idp.token)
	idp.Server = httptest.NewServer(mux)
	t.Cleanup(idp.Server.Close)
	return idp
}

// Issuer is the provider's URL.
func (i *IDP) Issuer() string { return i.Server.URL }

// SignInAs sets the claims used by the next authorization request.
func (i *IDP) SignInAs(c Claims) {
	i.mu.Lock()
	defer i.mu.Unlock()
	i.next = c
}

func (i *IDP) discovery(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, map[string]any{
		"issuer":                                i.Issuer(),
		"authorization_endpoint":                i.Issuer() + "/authorize",
		"token_endpoint":                        i.Issuer() + "/token",
		"jwks_uri":                              i.Issuer() + "/jwks",
		"id_token_signing_alg_values_supported": []string{"RS256"},
		"response_types_supported":              []string{"code"},
		"subject_types_supported":               []string{"public"},
	})
}

func (i *IDP) jwks(w http.ResponseWriter, _ *http.Request) {
	jwk := jose.JSONWebKey{Key: &i.key.PublicKey, KeyID: "k1", Algorithm: "RS256", Use: "sig"}
	writeJSON(w, jose.JSONWebKeySet{Keys: []jose.JSONWebKey{jwk}})
}

func (i *IDP) authorize(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	redirect := q.Get("redirect_uri")
	if q.Get("response_type") != "code" || q.Get("client_id") != i.ClientID || redirect == "" {
		http.Error(w, "bad authorization request", http.StatusBadRequest)
		return
	}
	if q.Get("code_challenge") == "" || q.Get("code_challenge_method") != "S256" {
		http.Error(w, "PKCE (S256) is required", http.StatusBadRequest)
		return
	}
	i.mu.Lock()
	claims := i.next
	i.mu.Unlock()
	code := random()
	i.mu.Lock()
	i.codes[code] = pending{
		claims: claims, nonce: q.Get("nonce"), redirect: redirect, clientID: q.Get("client_id"),
		challenge: q.Get("code_challenge"),
	}
	i.mu.Unlock()
	state := q.Get("state")
	if claims.StateOverride != "" {
		state = claims.StateOverride
	}
	target, _ := url.Parse(redirect)
	values := target.Query()
	values.Set("code", code)
	values.Set("state", state)
	target.RawQuery = values.Encode()
	http.Redirect(w, r, target.String(), http.StatusFound)
}

func (i *IDP) token(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, "bad form", http.StatusBadRequest)
		return
	}
	clientID, secret, ok := r.BasicAuth()
	if !ok {
		clientID, secret = r.Form.Get("client_id"), r.Form.Get("client_secret")
	}
	if clientID != i.ClientID || secret != i.ClientSecret {
		http.Error(w, `{"error":"invalid_client"}`, http.StatusUnauthorized)
		return
	}
	i.mu.Lock()
	p, found := i.codes[r.Form.Get("code")]
	delete(i.codes, r.Form.Get("code")) // single use
	i.mu.Unlock()
	if !found || r.Form.Get("redirect_uri") != p.redirect {
		http.Error(w, `{"error":"invalid_grant"}`, http.StatusBadRequest)
		return
	}
	if p.challenge != "" {
		sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
		if base64.RawURLEncoding.EncodeToString(sum[:]) != p.challenge {
			http.Error(w, `{"error":"invalid_grant","error_description":"PKCE verification failed"}`, http.StatusBadRequest)
			return
		}
	}
	idToken, err := i.sign(p)
	if err != nil {
		http.Error(w, "sign failed", http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{
		"access_token": "access-" + random(),
		"token_type":   "Bearer",
		"expires_in":   3600,
		"id_token":     idToken,
	})
}

func (i *IDP) sign(p pending) (string, error) {
	signer, err := jose.NewSigner(
		jose.SigningKey{Algorithm: jose.RS256, Key: jose.JSONWebKey{Key: i.key, KeyID: "k1"}},
		(&jose.SignerOptions{}).WithType("JWT"),
	)
	if err != nil {
		return "", err
	}
	c := p.claims
	iss, aud, nonce := i.Issuer(), p.clientID, p.nonce
	if c.IssuerOverride != "" {
		iss = c.IssuerOverride
	}
	if c.AudienceOverride != "" {
		aud = c.AudienceOverride
	}
	if c.NonceOverride != "" {
		nonce = c.NonceOverride
	}
	now := time.Now()
	exp := now.Add(10 * time.Minute)
	if c.Expired {
		exp = now.Add(-10 * time.Minute)
	}
	standard := jwt.Claims{
		Issuer: iss, Subject: c.Subject, Audience: jwt.Audience{aud},
		IssuedAt: jwt.NewNumericDate(now.Add(-time.Minute)), Expiry: jwt.NewNumericDate(exp),
	}
	extra := map[string]any{"email": c.Email, "email_verified": c.EmailVerified, "nonce": nonce}
	return jwt.Signed(signer).Claims(standard).Claims(extra).Serialize()
}

func random() string {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
