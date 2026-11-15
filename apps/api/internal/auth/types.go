// Package auth holds sign-in: password sign-in through Authboss behind a bearer-token layer, and a
// link-only Google sign-in (x/oauth2 + go-oidc). Storage sits behind small interfaces; the
// PostgreSQL implementations arrive with tasks T13 and T16.
package auth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"note/api/internal/apperr"
)

var (
	// ErrUserNotFound means no account matches.
	ErrUserNotFound = errors.New("auth: user not found")
	// ErrNoSession means the token is unknown, expired or revoked.
	ErrNoSession = apperr.ErrNoSession
	// ErrBadState means the OAuth state is missing, unknown, used or expired.
	ErrBadState = errors.New("auth: bad oauth state")
	// ErrBadCode means the one-time login code is unknown, used, expired or does not match the verifier.
	ErrBadCode = errors.New("auth: bad login code")
	// ErrUnknownIdentity means the Google identity is not linked to any account and may not be.
	ErrUnknownIdentity = errors.New("auth: unknown identity")
	// ErrIdentityTaken means the provider identity is already linked to an account.
	ErrIdentityTaken = errors.New("auth: identity already linked")
	// ErrAlreadyLinked means the account already has an identity for that provider.
	ErrAlreadyLinked = errors.New("auth: account already has this provider linked")
	// ErrLastMethod means unlinking would leave the account with no way to sign in.
	ErrLastMethod = errors.New("auth: cannot remove the last sign-in method")
)

// User is an account as sign-in needs it.
type User struct {
	ID           string
	Email        string
	Username     string
	PasswordHash string
}

// Accounts finds accounts. Implementations never create an account and never return a disabled one.
type Accounts interface {
	// FindByEmail looks up by email, case-insensitively. There is no lookup by username.
	FindByEmail(ctx context.Context, email string) (*User, error)
	FindByID(ctx context.Context, id string) (*User, error)
}

// Directory is Accounts plus the linked sign-in identities (task T16 adds the PostgreSQL version).
type Directory interface {
	Accounts
	FindByIdentity(ctx context.Context, provider, subject string) (*User, error)
	// HasIdentity reports whether the account already has a linked identity for the provider.
	HasIdentity(ctx context.Context, userID, provider string) (bool, error)
	// LinkIdentity links an identity. It fails with ErrIdentityTaken when the provider identity
	// belongs to an account already, and with ErrAlreadyLinked when the account has one.
	LinkIdentity(ctx context.Context, userID, provider, subject, email string) error
	// UnlinkIdentity removes the account's identity for the provider. It fails with ErrLastMethod
	// when the account has no password, so it would be left with no way to sign in.
	UnlinkIdentity(ctx context.Context, userID, provider string) error
}

// Pair is what a sign-in or a refresh answers: a short-lived access token (JWT) and the session's
// refresh token. Times are UTC.
type Pair struct {
	AccessToken    string
	AccessExpires  time.Time
	RefreshToken   string
	RefreshExpires time.Time
	SessionID      string
}

// Sessions stores sessions. A session is reached by the SHA-256 of its current refresh token or
// of any token it retired; no token is ever stored in clear.
type Sessions interface {
	// Create starts a session for an enabled user (ErrUserNotFound otherwise) and returns its pair.
	Create(ctx context.Context, userID, label string) (Pair, error)
	// CreateForPassword is Create for a sign-in that just verified a password whose stored hash was
	// verifiedHash. It starts the session only while the account is enabled and its hash is still
	// verifiedHash (checked under a lock that a password change or reset conflicts with); otherwise
	// ErrPasswordChanged and no session. So a sign-in that read the old hash cannot outlive the
	// change that ended every session.
	CreateForPassword(ctx context.Context, userID, label, verifiedHash string) (Pair, error)
	// Refresh rotates the refresh token and returns a new pair. The previous token sent again
	// within 30 s of the rotation answers the same refresh token (with a fresh access token). Any
	// other retired token (the previous one after 30 s, or any older one) ends the whole session.
	// Unknown, expired, revoked and disabled-user tokens give ErrNoSession.
	Refresh(ctx context.Context, refreshToken string) (Pair, error)
	// Alive returns the user of a live session, or ErrNoSession.
	Alive(ctx context.Context, sessionID string) (userID string, err error)
	// Revoke ends one session and announces it. An unknown or already ended session is not an error.
	Revoke(ctx context.Context, sessionID string) error
	// RevokeAll ends every session of a user and announces it.
	RevokeAll(ctx context.Context, userID string) error
	// RevokeOthersTx ends every session of the user except keepSessionID inside the caller's
	// transaction, announcing each one (delivered when the transaction commits).
	RevokeOthersTx(ctx context.Context, tx pgx.Tx, userID, keepSessionID string) error
	// ReissueTx rotates this session's refresh token inside the caller's transaction exactly as
	// Refresh does (the current token is retired with its 30 s grace; the expiry slides, never past
	// the cap) and issues a new access token for the same session. The new pair is valid only when
	// the transaction commits. A dead session gives ErrNoSession.
	ReissueTx(ctx context.Context, tx pgx.Tx, sessionID string) (Pair, error)
}

// FlowRecord is one pending Google sign-in, found by the hash of its state.
type FlowRecord struct {
	StateHash      []byte
	NonceHash      []byte
	ServerVerifier string // PKCE verifier for the server <-> Google leg
	AppChallenge   string // PKCE challenge from the app for the app <-> server leg
	RedirectURI    string
	LinkUserID     string // set when a signed-in user is linking Google; empty for a sign-in
	ExpiresAt      time.Time
}

// CodeRecord is a one-time login code handed to the app after a successful Google sign-in.
type CodeRecord struct {
	CodeHash     []byte
	UserID       string
	AppChallenge string
	// Kind is "login" (exchange for a session) or "link" (complete a Google link). A code only
	// works for its own kind.
	Kind string
	// Subject and Email are what Google proved, kept for a "link" code until it is completed.
	Subject   string
	Email     string
	ExpiresAt time.Time
}

// FlowStore keeps flows and login codes. Take* removes the record: each can be used once.
type FlowStore interface {
	SaveFlow(ctx context.Context, f FlowRecord) error
	TakeFlow(ctx context.Context, stateHash []byte) (FlowRecord, error)
	SaveCode(ctx context.Context, c CodeRecord) error
	TakeCode(ctx context.Context, codeHash []byte) (CodeRecord, error)
	// DeleteExpired removes flows and codes past their expiry and returns how many were removed.
	DeleteExpired(ctx context.Context, now time.Time) (int, error)
}

// S256 is the PKCE challenge of a verifier (RFC 7636).
func S256(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}
