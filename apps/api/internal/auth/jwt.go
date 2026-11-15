package auth

import (
	"fmt"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	// AccessLifetime is how long an access token stays valid.
	AccessLifetime = 15 * time.Minute
	// Issuer is the iss claim of every access token this server signs and accepts.
	Issuer = "note-api"

	minKeyLen = 32
	algHS256  = "HS256"
)

// Claims is what a verified access token says. Times are UTC.
type Claims struct {
	UserID    string
	SessionID string
	IssuedAt  time.Time
	ExpiresAt time.Time
}

// Tokens signs and verifies access tokens (JWT, HS256) with one secret key.
type Tokens struct {
	key []byte
	now func() time.Time
}

// NewTokens returns a signer/verifier. The key must be at least 32 bytes; now is the clock
// (time.Now in production).
func NewTokens(key []byte, now func() time.Time) (*Tokens, error) {
	if len(key) < minKeyLen {
		return nil, fmt.Errorf("auth: JWT signing key must be at least %d bytes", minKeyLen)
	}
	if now == nil {
		now = time.Now
	}
	return &Tokens{key: append([]byte(nil), key...), now: now}, nil
}

type accessClaims struct {
	SessionID string `json:"sid"`
	jwt.RegisteredClaims
}

// Issue signs an access token for the session. expires is the token's exp (UTC, whole seconds).
func (t *Tokens) Issue(userID, sessionID string) (token string, expires time.Time, err error) {
	issued := t.now().UTC().Truncate(time.Second)
	expires = issued.Add(AccessLifetime)
	claims := accessClaims{
		SessionID: sessionID,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   userID,
			Issuer:    Issuer,
			IssuedAt:  jwt.NewNumericDate(issued),
			ExpiresAt: jwt.NewNumericDate(expires),
		},
	}
	token, err = jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(t.key)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("auth: sign access token: %w", err)
	}
	return token, expires, nil
}

// Verify checks the signature (HS256 only), issuer and expiry, and returns the claims. Every
// failure is ErrNoSession; the cause is never exposed to the caller.
func (t *Tokens) Verify(token string) (Claims, error) {
	var parsed accessClaims
	_, err := jwt.ParseWithClaims(token, &parsed, func(*jwt.Token) (any, error) { return t.key, nil },
		jwt.WithValidMethods([]string{algHS256}),
		jwt.WithIssuer(Issuer),
		jwt.WithTimeFunc(t.now),
		jwt.WithExpirationRequired(),
	)
	if err != nil {
		return Claims{}, ErrNoSession
	}
	if parsed.Subject == "" || parsed.SessionID == "" || parsed.IssuedAt == nil || parsed.ExpiresAt == nil {
		return Claims{}, ErrNoSession
	}
	return Claims{
		UserID:    parsed.Subject,
		SessionID: parsed.SessionID,
		IssuedAt:  parsed.IssuedAt.UTC(),
		ExpiresAt: parsed.ExpiresAt.UTC(),
	}, nil
}
