// Package oauth lets AI agents (Claude, Cursor, …) work on a person's notes with that person's
// agreement. It is an OAuth 2.1 authorization server with OpenID Connect discovery: agents register
// themselves (RFC 7591), the person signs in and agrees on a consent page, and the agent gets a short
// access token for the MCP endpoint and a rotating refresh token. Every authorization uses PKCE.
// A grant can be revoked at once from the app.
package oauth

import (
	"context"
	"errors"
	"time"
)

// Scopes an agent can ask for. "openid" and "email" only shape the ID token and userinfo.
const (
	ScopeNotesRead  = "notes:read"
	ScopeNotesWrite = "notes:write"
	ScopeTasksRead  = "tasks:read"
	ScopeTasksWrite = "tasks:write"
	ScopeOpenID     = "openid"
	ScopeEmail      = "email"
)

// AllScopes lists what the server offers, in the order the consent page shows them.
var AllScopes = []string{ScopeNotesRead, ScopeNotesWrite, ScopeTasksRead, ScopeTasksWrite, ScopeOpenID, ScopeEmail}

// Lifetimes.
const (
	AccessLifetime   = 30 * time.Minute
	RequestLifetime  = 10 * time.Minute
	CodeLifetime     = time.Minute
	RefreshLifetime  = 90 * 24 * time.Hour
	RefreshReuseWait = 10 * time.Second // a refresh token sent again this soon after its rotation is a lost reply, not theft
)

var (
	// ErrNotFound means no such client, request, code or grant (or it expired, was used or revoked).
	ErrNotFound = errors.New("oauth: not found")
	// ErrReuse means a retired refresh token was presented; the grant has been revoked.
	ErrReuse = errors.New("oauth: refresh token reused")
)

// Client is an agent that registered itself.
type Client struct {
	ID           string
	Name         string
	RedirectURIs []string
}

// Request is an authorization request waiting for the person to sign in and decide.
type Request struct {
	ClientID      string
	RedirectURI   string
	Scope         []string
	State         string
	CodeChallenge string
	Nonce         string
	Resource      string
	UserID        string // empty until the person signed in
	ExpiresAt     time.Time
}

// Code is an authorization code, single use.
type Code struct {
	ClientID      string
	UserID        string
	RedirectURI   string
	Scope         []string
	CodeChallenge string
	Nonce         string
	Resource      string
	ExpiresAt     time.Time
}

// Grant is what a person agreed to: one agent, some scopes.
type Grant struct {
	ID               string
	UserID           string
	ClientID         string
	ClientName       string
	Scope            []string
	CreatedAt        time.Time
	LastUsedAt       *time.Time
	RefreshExpiresAt time.Time
}

// Store keeps clients, requests, codes and grants. Hashes are SHA-256 of the secret value.
type Store interface {
	CreateClient(ctx context.Context, c Client) error
	Client(ctx context.Context, id string) (Client, error)

	SaveRequest(ctx context.Context, hash [32]byte, r Request) error
	Request(ctx context.Context, hash [32]byte, now time.Time) (Request, error)
	SetRequestUser(ctx context.Context, hash [32]byte, userID string) error
	DeleteRequest(ctx context.Context, hash [32]byte) error

	SaveCode(ctx context.Context, hash [32]byte, c Code) error
	// TakeCode returns the code and removes it, so it works once. An expired code is ErrNotFound.
	TakeCode(ctx context.Context, hash [32]byte, now time.Time) (Code, error)

	CreateGrant(ctx context.Context, g Grant, refreshHash [32]byte) (Grant, error)
	// Rotate swaps the refresh token of the grant that holds presented for newHash and returns the
	// grant. A retired token sent more than RefreshReuseWait after its rotation revokes the grant
	// (ErrReuse). Unknown, expired and revoked are ErrNotFound.
	Rotate(ctx context.Context, presented, newHash [32]byte, now time.Time) (Grant, error)
	// Grant returns a live (not revoked, not expired) grant.
	Grant(ctx context.Context, id string, now time.Time) (Grant, error)
	Touch(ctx context.Context, id string, now time.Time) error
	List(ctx context.Context, userID string, now time.Time) ([]Grant, error)
	// Revoke ends a grant of the user (another person's grant is ErrNotFound).
	Revoke(ctx context.Context, userID, id string) error
	// RevokeByRefresh ends the grant that holds the refresh token (nothing happens for an unknown one).
	RevokeByRefresh(ctx context.Context, hash [32]byte) error
	// DeleteExpired removes requests and codes past their time and grants past their refresh time.
	DeleteExpired(ctx context.Context, now time.Time) error
}
