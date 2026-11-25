//go:build integration

package oauth

import (
	"context"
	"errors"
	"testing"
	"time"

	"note/api/internal/testdb"
)

// The PostgreSQL store must behave like MemStore: these run the same rules against a real database.
func TestPGStoreFollowsTheSameRules(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t)
	s := NewPGStore(pool)
	var user, other string
	if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ('a@example.test', 'x') RETURNING id::text`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ('b@example.test', 'x') RETURNING id::text`).Scan(&other); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	client := Client{ID: "client-id-0123456789abcdef", Name: "Claude", RedirectURIs: []string{"https://claude.example.test/cb"}}
	if err := s.CreateClient(ctx, client); err != nil {
		t.Fatal(err)
	}
	if got, err := s.Client(ctx, client.ID); err != nil || got.Name != "Claude" || len(got.RedirectURIs) != 1 {
		t.Fatalf("client: %+v %v", got, err)
	}
	if _, err := s.Client(ctx, "nope"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown client: %v", err)
	}

	// a request: saved, signed in, expires, deleted
	h := hashOf("request-secret")
	if err := s.SaveRequest(ctx, h, Request{ClientID: client.ID, RedirectURI: client.RedirectURIs[0], Scope: []string{"notes:read"}, State: "st", CodeChallenge: challengeOf(verifier), ExpiresAt: now.Add(time.Minute)}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetRequestUser(ctx, h, user); err != nil {
		t.Fatal(err)
	}
	r, err := s.Request(ctx, h, now)
	if err != nil || r.UserID != user || r.State != "st" || r.Nonce != "" {
		t.Fatalf("request: %+v %v", r, err)
	}
	if _, err := s.Request(ctx, h, now.Add(2*time.Minute)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired request: %v", err)
	}

	// a code works once
	ch := hashOf("code")
	if err := s.SaveCode(ctx, ch, Code{ClientID: client.ID, UserID: user, RedirectURI: client.RedirectURIs[0], Scope: []string{"notes:read"}, CodeChallenge: "c", ExpiresAt: now.Add(time.Minute)}); err != nil {
		t.Fatal(err)
	}
	if c, err := s.TakeCode(ctx, ch, now); err != nil || c.UserID != user {
		t.Fatalf("take: %+v %v", c, err)
	}
	if _, err := s.TakeCode(ctx, ch, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second take: %v", err)
	}

	// a grant: rotate, lost reply, reuse, revoke
	first := hashOf("r1")
	g, err := s.CreateGrant(ctx, Grant{UserID: user, ClientID: client.ID, Scope: []string{"notes:read", "notes:write"}, CreatedAt: now, RefreshExpiresAt: now.Add(RefreshLifetime)}, first)
	if err != nil || g.ClientName != "Claude" {
		t.Fatalf("grant: %+v %v", g, err)
	}
	second := hashOf("r2")
	if got, err := s.Rotate(ctx, first, second, now); err != nil || got.ID != g.ID {
		t.Fatalf("rotate: %+v %v", got, err)
	}
	third := hashOf("r3")
	if _, err := s.Rotate(ctx, first, third, now.Add(time.Second)); err != nil { // the reply was lost
		t.Fatalf("retry of the retired token: %v", err)
	}
	if _, err := s.Rotate(ctx, second, hashOf("r4"), now.Add(2*time.Second)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("the discarded token: %v", err)
	}
	if _, err := s.Rotate(ctx, first, hashOf("r5"), now.Add(time.Minute)); !errors.Is(err, ErrReuse) {
		t.Fatalf("reuse: %v", err)
	}
	if _, err := s.Grant(ctx, g.ID, now.Add(time.Minute)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a grant ended by reuse is still alive: %v", err)
	}

	// listing and revoking are per person
	g2, err := s.CreateGrant(ctx, Grant{UserID: user, ClientID: client.ID, Scope: []string{"notes:read"}, CreatedAt: now, RefreshExpiresAt: now.Add(RefreshLifetime)}, hashOf("x1"))
	if err != nil {
		t.Fatal(err)
	}
	if list, _ := s.List(ctx, user, now); len(list) != 1 || list[0].ID != g2.ID {
		t.Fatalf("list: %+v", list)
	}
	if list, _ := s.List(ctx, other, now); len(list) != 0 {
		t.Fatalf("another person sees grants: %+v", list)
	}
	if err := s.Revoke(ctx, other, g2.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("revoked by someone else: %v", err)
	}
	if err := s.RevokeByRefresh(ctx, hashOf("x1")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Grant(ctx, g2.ID, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("after revoke: %v", err)
	}
	if err := s.DeleteExpired(ctx, now.Add(RefreshLifetime+time.Hour)); err != nil {
		t.Fatal(err)
	}
}
