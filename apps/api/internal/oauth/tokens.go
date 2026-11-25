package oauth

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// Principal is who an access token speaks for.
type Principal struct {
	UserID   string
	GrantID  string
	ClientID string
	Scope    []string
}

// Has reports whether the token carries the scope.
func (p Principal) Has(scope string) bool {
	for _, s := range p.Scope {
		if s == scope {
			return true
		}
	}
	return false
}

// ErrInvalidToken means the access token is not valid (bad signature, expired, wrong audience, or
// its grant was revoked).
var ErrInvalidToken = errors.New("oauth: invalid token")

type accessClaims struct {
	GrantID  string `json:"gid"`
	ClientID string `json:"cid"`
	Scope    string `json:"scope"`
	jwt.RegisteredClaims
}

// derive makes a key for one purpose from the server's secret, so the agents' tokens can never be
// mistaken for the app's own access tokens (a different key and issuer).
func derive(secret []byte, purpose string) []byte {
	h := hmac.New(sha256.New, secret)
	h.Write([]byte(purpose))
	return h.Sum(nil)
}

func (s *Server) signAccess(userID, grantID, clientID string, scope []string, now time.Time) (string, error) {
	c := accessClaims{
		GrantID: grantID, ClientID: clientID, Scope: strings.Join(scope, " "),
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer: s.cfg.BaseURL, Subject: userID, Audience: jwt.ClaimStrings{s.cfg.Resource},
			IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(AccessLifetime)),
		},
	}
	return jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString(s.accessKey)
}

// Verify checks an access token for the MCP endpoint: signature, issuer, audience, expiry, and that
// its grant is still alive (revoking a grant stops the agent at once).
func (s *Server) Verify(ctx context.Context, token string) (Principal, error) {
	var c accessClaims
	_, err := jwt.ParseWithClaims(token, &c, func(*jwt.Token) (any, error) { return s.accessKey, nil },
		jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer(s.cfg.BaseURL), jwt.WithAudience(s.cfg.Resource),
		jwt.WithTimeFunc(s.now), jwt.WithExpirationRequired())
	if err != nil || c.Subject == "" || c.GrantID == "" {
		return Principal{}, ErrInvalidToken
	}
	if _, err := s.grants.alive(ctx, c.GrantID, s.now()); err != nil {
		if errors.Is(err, ErrNotFound) {
			return Principal{}, ErrInvalidToken
		}
		return Principal{}, err
	}
	return Principal{UserID: c.Subject, GrantID: c.GrantID, ClientID: c.ClientID, Scope: strings.Fields(c.Scope)}, nil
}

// idSigner signs ID tokens with ES256. The key lives for the life of the process: an ID token is
// used at once, and the key set is published at /oauth/jwks.json.
type idSigner struct {
	key *ecdsa.PrivateKey
	kid string
}

func newIDSigner() (*idSigner, error) {
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(elliptic.Marshal(elliptic.P256(), k.X, k.Y))
	return &idSigner{key: k, kid: base64.RawURLEncoding.EncodeToString(sum[:8])}, nil
}

func (s *Server) signID(userID, email, clientID, nonce string, withEmail bool, now time.Time) (string, error) {
	claims := jwt.MapClaims{
		"iss": s.cfg.BaseURL, "sub": userID, "aud": clientID,
		"iat": now.Unix(), "exp": now.Add(AccessLifetime).Unix(), "auth_time": now.Unix(),
	}
	if nonce != "" {
		claims["nonce"] = nonce
	}
	if withEmail && email != "" {
		claims["email"] = email
	}
	t := jwt.NewWithClaims(jwt.SigningMethodES256, claims)
	t.Header["kid"] = s.id.kid
	return t.SignedString(s.id.key)
}

func (s *idSigner) jwk() map[string]string {
	pad := func(b []byte) []byte {
		out := make([]byte, 32)
		copy(out[32-len(b):], b)
		return out
	}
	return map[string]string{
		"kty": "EC", "crv": "P-256", "alg": "ES256", "use": "sig", "kid": s.kid,
		"x": base64.RawURLEncoding.EncodeToString(pad(s.key.X.Bytes())),
		"y": base64.RawURLEncoding.EncodeToString(pad(s.key.Y.Bytes())),
	}
}

// newSecret makes a random URL-safe secret of 32 bytes and its SHA-256.
func newSecret() (secret string, hash [32]byte) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic("oauth: no randomness")
	}
	secret = base64.RawURLEncoding.EncodeToString(b)
	return secret, sha256.Sum256([]byte(secret))
}

func hashOf(secret string) [32]byte { return sha256.Sum256([]byte(secret)) }

// pkceOK checks code_verifier against the stored S256 challenge in constant time.
func pkceOK(verifier, challenge string) bool {
	if len(verifier) < 43 || len(verifier) > 128 {
		return false
	}
	sum := sha256.Sum256([]byte(verifier))
	want := base64.RawURLEncoding.EncodeToString(sum[:])
	return subtle.ConstantTimeCompare([]byte(want), []byte(challenge)) == 1
}
