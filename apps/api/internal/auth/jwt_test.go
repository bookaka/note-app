package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func testKey(fill byte) []byte {
	key := make([]byte, 32)
	for i := range key {
		key[i] = fill
	}
	return key
}

func fixedClock(at time.Time) func() time.Time { return func() time.Time { return at } }

var jwtEpoch = time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)

func newTestTokens(t *testing.T, key []byte, at time.Time) *Tokens {
	t.Helper()
	tokens, err := NewTokens(key, fixedClock(at))
	if err != nil {
		t.Fatal(err)
	}
	return tokens
}

func b64(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

// handBuilt assembles header.payload.signature without the jwt library so a test can use an
// algorithm or claim the signer would never produce.
func handBuilt(header, payload string, sign func(signingInput string) []byte) string {
	input := b64([]byte(header)) + "." + b64([]byte(payload))
	return input + "." + b64(sign(input))
}

func hmacSHA256(key []byte) func(string) []byte {
	return func(in string) []byte {
		m := hmac.New(sha256.New, key)
		m.Write([]byte(in))
		return m.Sum(nil)
	}
}

func hmacSHA512(key []byte) func(string) []byte {
	return func(in string) []byte {
		m := hmac.New(sha512.New, key)
		m.Write([]byte(in))
		return m.Sum(nil)
	}
}

func TestIssueVerifyRoundTrip(t *testing.T) {
	tokens := newTestTokens(t, testKey(1), jwtEpoch)
	token, expires, err := tokens.Issue("user-1", "session-1")
	if err != nil {
		t.Fatal(err)
	}
	if want := jwtEpoch.Add(AccessLifetime); !expires.Equal(want) {
		t.Errorf("expires = %v, want %v", expires, want)
	}
	claims, err := tokens.Verify(token)
	if err != nil {
		t.Fatal(err)
	}
	want := Claims{UserID: "user-1", SessionID: "session-1", IssuedAt: jwtEpoch, ExpiresAt: jwtEpoch.Add(AccessLifetime)}
	if claims.UserID != want.UserID || claims.SessionID != want.SessionID ||
		!claims.IssuedAt.Equal(want.IssuedAt) || !claims.ExpiresAt.Equal(want.ExpiresAt) {
		t.Errorf("claims = %+v, want %+v", claims, want)
	}
	if got := claims.ExpiresAt.Sub(claims.IssuedAt); got != 15*time.Minute {
		t.Errorf("exp - iat = %v, want 15m", got)
	}
	if claims.IssuedAt.Location() != time.UTC || claims.ExpiresAt.Location() != time.UTC {
		t.Error("claim times must be UTC")
	}
}

func TestVerifyRefusesExpired(t *testing.T) {
	issuer := newTestTokens(t, testKey(1), jwtEpoch)
	token, _, err := issuer.Issue("user-1", "session-1")
	if err != nil {
		t.Fatal(err)
	}
	// Exactly at exp the token is already dead; one second before it is still good.
	if _, err := newTestTokens(t, testKey(1), jwtEpoch.Add(AccessLifetime-time.Second)).Verify(token); err != nil {
		t.Errorf("a token just inside its lifetime must verify: %v", err)
	}
	late := newTestTokens(t, testKey(1), jwtEpoch.Add(AccessLifetime+time.Second))
	if _, err := late.Verify(token); !errors.Is(err, ErrNoSession) {
		t.Errorf("expired token: err = %v, want ErrNoSession", err)
	}
}

func TestVerifyRefusesWrongKey(t *testing.T) {
	token, _, err := newTestTokens(t, testKey(1), jwtEpoch).Issue("user-1", "session-1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := newTestTokens(t, testKey(2), jwtEpoch).Verify(token); !errors.Is(err, ErrNoSession) {
		t.Errorf("wrong key: err = %v, want ErrNoSession", err)
	}
}

func TestVerifyRefusesAlgNone(t *testing.T) {
	tokens := newTestTokens(t, testKey(1), jwtEpoch)
	payload := `{"sub":"user-1","sid":"session-1","iss":"note-api","iat":1794744000,"exp":1794744900}`
	token := b64([]byte(`{"alg":"none","typ":"JWT"}`)) + "." + b64([]byte(payload)) + "."
	if _, err := tokens.Verify(token); !errors.Is(err, ErrNoSession) {
		t.Errorf("alg none: err = %v, want ErrNoSession", err)
	}
}

func TestVerifyRefusesHS512(t *testing.T) {
	key := testKey(1)
	tokens := newTestTokens(t, key, jwtEpoch)
	payload := `{"sub":"user-1","sid":"session-1","iss":"note-api","iat":1794744000,"exp":1794744900}`
	token := handBuilt(`{"alg":"HS512","typ":"JWT"}`, payload, hmacSHA512(key))
	if _, err := tokens.Verify(token); !errors.Is(err, ErrNoSession) {
		t.Errorf("HS512 with the right key: err = %v, want ErrNoSession", err)
	}
	// The same hand-built shape with HS256 is accepted, so the refusal above is about the algorithm.
	good := handBuilt(`{"alg":"HS256","typ":"JWT"}`, payload, hmacSHA256(key))
	if _, err := tokens.Verify(good); err != nil {
		t.Errorf("control token must verify: %v", err)
	}
}

func TestVerifyRefusesWrongIssuer(t *testing.T) {
	key := testKey(1)
	tokens := newTestTokens(t, key, jwtEpoch)
	payload := `{"sub":"user-1","sid":"session-1","iss":"someone-else","iat":1794744000,"exp":1794744900}`
	token := handBuilt(`{"alg":"HS256","typ":"JWT"}`, payload, hmacSHA256(key))
	if _, err := tokens.Verify(token); !errors.Is(err, ErrNoSession) {
		t.Errorf("wrong issuer: err = %v, want ErrNoSession", err)
	}
}

func TestVerifyRefusesTampered(t *testing.T) {
	tokens := newTestTokens(t, testKey(1), jwtEpoch)
	token, _, err := tokens.Issue("user-1", "session-1")
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(token, ".")
	body, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(body), "user-1") {
		t.Fatalf("payload does not hold the subject: %s", body)
	}
	// Same-length change, so the payload stays valid JSON and only the signature is wrong.
	parts[1] = base64.RawURLEncoding.EncodeToString([]byte(strings.Replace(string(body), "user-1", "user-2", 1)))
	tampered := strings.Join(parts, ".")
	if _, _, err := jwt.NewParser().ParseUnverified(tampered, jwt.MapClaims{}); err != nil {
		t.Fatalf("tampered token must still parse, so that only the signature is at fault: %v", err)
	}
	if _, err := tokens.Verify(tampered); !errors.Is(err, ErrNoSession) {
		t.Errorf("tampered payload: err = %v, want ErrNoSession", err)
	}
}

func TestVerifyRefusesMissingExpiryAndGarbage(t *testing.T) {
	key := testKey(1)
	tokens := newTestTokens(t, key, jwtEpoch)
	noExp := handBuilt(`{"alg":"HS256","typ":"JWT"}`, `{"sub":"user-1","sid":"session-1","iss":"note-api","iat":1794744000}`, hmacSHA256(key))
	noSub := handBuilt(`{"alg":"HS256","typ":"JWT"}`, `{"sid":"session-1","iss":"note-api","iat":1794744000,"exp":1794744900}`, hmacSHA256(key))
	noSid := handBuilt(`{"alg":"HS256","typ":"JWT"}`, `{"sub":"user-1","iss":"note-api","iat":1794744000,"exp":1794744900}`, hmacSHA256(key))
	for name, token := range map[string]string{"no exp": noExp, "no sub": noSub, "no sid": noSid, "empty": "", "garbage": "not.a.token", "opaque session token": "ns_abc"} {
		if _, err := tokens.Verify(token); !errors.Is(err, ErrNoSession) {
			t.Errorf("%s: err = %v, want ErrNoSession", name, err)
		}
	}
}

func TestIssueUsesStandardClaims(t *testing.T) {
	token, _, err := newTestTokens(t, testKey(1), jwtEpoch).Issue("user-1", "session-1")
	if err != nil {
		t.Fatal(err)
	}
	parsed, _, err := jwt.NewParser().ParseUnverified(token, jwt.MapClaims{})
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Method.Alg() != "HS256" {
		t.Errorf("alg = %s", parsed.Method.Alg())
	}
	m := parsed.Claims.(jwt.MapClaims)
	if m["sub"] != "user-1" || m["sid"] != "session-1" || m["iss"] != "note-api" {
		t.Errorf("claims = %v", m)
	}
	if m["iat"] != float64(jwtEpoch.Unix()) || m["exp"] != float64(jwtEpoch.Add(AccessLifetime).Unix()) {
		t.Errorf("iat/exp must be Unix seconds: %v", m)
	}
}

func TestNewTokensShortKey(t *testing.T) {
	if _, err := NewTokens(make([]byte, 31), time.Now); err == nil {
		t.Error("a 31-byte key must be refused")
	}
	if _, err := NewTokens(nil, time.Now); err == nil {
		t.Error("a nil key must be refused")
	}
	if _, err := NewTokens(make([]byte, 32), time.Now); err != nil {
		t.Errorf("a 32-byte key must be accepted: %v", err)
	}
}
