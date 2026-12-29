//go:build integration

package auth

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"note/api/internal/testdb"
)

func TestPGIdentitiesLinkFindAndUnlink(t *testing.T) {
	pool := testdb.New(t)
	accounts := NewPGAccounts(pool)
	ctx := context.Background()
	withPassword := insertUser(t, pool, "a@example.test", "alice", false)
	otherID := insertUser(t, pool, "b@example.test", "", false)

	if err := accounts.LinkIdentity(ctx, withPassword, "google", "sub-1", "a@example.test"); err != nil {
		t.Fatal(err)
	}
	if u, err := accounts.FindByIdentity(ctx, "google", "sub-1"); err != nil || u.ID != withPassword {
		t.Errorf("FindByIdentity: %v %v", u, err)
	}
	if ok, _ := accounts.HasIdentity(ctx, withPassword, "google"); !ok {
		t.Error("HasIdentity must be true")
	}
	if ok, _ := accounts.HasIdentity(ctx, otherID, "google"); ok {
		t.Error("the other account has none")
	}
	if err := accounts.LinkIdentity(ctx, otherID, "google", "sub-1", "b@example.test"); !errors.Is(err, ErrIdentityTaken) {
		t.Errorf("one identity, one account: %v", err)
	}
	if err := accounts.LinkIdentity(ctx, withPassword, "google", "sub-2", "a@example.test"); !errors.Is(err, ErrAlreadyLinked) {
		t.Errorf("one identity per provider per account: %v", err)
	}
	if err := accounts.LinkIdentity(ctx, "not-a-uuid", "google", "sub-9", ""); !errors.Is(err, ErrUserNotFound) {
		t.Errorf("malformed user id: %v", err)
	}
	gone := insertUser(t, pool, "gone@example.test", "", true)
	if err := accounts.LinkIdentity(ctx, gone, "google", "sub-gone", ""); !errors.Is(err, ErrUserNotFound) {
		t.Errorf("a disabled account cannot be linked: %v", err)
	}

	if err := accounts.UnlinkIdentity(ctx, withPassword, "google"); err != nil {
		t.Fatalf("an account with a password may unlink: %v", err)
	}
	if _, err := accounts.FindByIdentity(ctx, "google", "sub-1"); !errors.Is(err, ErrUserNotFound) {
		t.Errorf("unlinked: %v", err)
	}
	if err := accounts.UnlinkIdentity(ctx, withPassword, "google"); err != nil {
		t.Errorf("unlinking nothing is not an error: %v", err)
	}
}

func TestPGUnlinkNeverRemovesTheLastWayToSignIn(t *testing.T) {
	pool := testdb.New(t)
	accounts := NewPGAccounts(pool)
	ctx := context.Background()
	var id string
	if err := pool.QueryRow(ctx, `INSERT INTO users (email) VALUES ('g@example.test') RETURNING id::text`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if err := accounts.LinkIdentity(ctx, id, "google", "sub-g", "g@example.test"); err != nil {
		t.Fatal(err)
	}
	if err := accounts.UnlinkIdentity(ctx, id, "google"); !errors.Is(err, ErrLastMethod) {
		t.Fatalf("a Google-only account must keep its identity: %v", err)
	}
	if _, err := accounts.FindByIdentity(ctx, "google", "sub-g"); err != nil {
		t.Errorf("the identity must still be there: %v", err)
	}
}

func TestPGFindByIdentityIgnoresDisabledAccounts(t *testing.T) {
	pool := testdb.New(t)
	accounts := NewPGAccounts(pool)
	ctx := context.Background()
	id := insertUser(t, pool, "a@example.test", "", false)
	_ = accounts.LinkIdentity(ctx, id, "google", "sub-1", "")
	if _, err := pool.Exec(ctx, `UPDATE users SET disabled_at = now()`); err != nil {
		t.Fatal(err)
	}
	if _, err := accounts.FindByIdentity(ctx, "google", "sub-1"); !errors.Is(err, ErrUserNotFound) {
		t.Errorf("a disabled account must not sign in through Google: %v", err)
	}
}

func TestOnlyOneOfManyConcurrentLinksWins(t *testing.T) {
	pool := testdb.New(t)
	accounts := NewPGAccounts(pool)
	ctx := context.Background()
	ids := make([]string, 8)
	for i := range ids {
		ids[i] = insertUser(t, pool, fmt.Sprintf("u%d@example.test", i), "", false)
	}
	var wg sync.WaitGroup
	results := make(chan error, len(ids))
	for _, id := range ids {
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			results <- accounts.LinkIdentity(ctx, id, "google", "same-subject", "")
		}(id)
	}
	wg.Wait()
	close(results)
	ok, taken := 0, 0
	for err := range results {
		switch {
		case err == nil:
			ok++
		case errors.Is(err, ErrIdentityTaken):
			taken++
		default:
			t.Errorf("unexpected: %v", err)
		}
	}
	if ok != 1 || taken != len(ids)-1 {
		t.Errorf("ok=%d taken=%d, want 1 and %d", ok, taken, len(ids)-1)
	}
}

func TestPGFlowsRoundTripAndAreSingleUse(t *testing.T) {
	pool := testdb.New(t)
	flows := NewPGFlows(pool)
	ctx := context.Background()
	uid := insertUser(t, pool, "a@example.test", "", false)
	expires := time.Now().Add(10 * time.Minute).UTC().Truncate(time.Microsecond)
	rec := FlowRecord{StateHash: hashOf("state-1"), NonceHash: hashOf("nonce-1"), ServerVerifier: "v", AppChallenge: strings.Repeat("c", 43),
		RedirectURI: "notes://auth/callback", LinkUserID: uid, ExpiresAt: expires}
	if err := flows.SaveFlow(ctx, rec); err != nil {
		t.Fatal(err)
	}
	got, err := flows.TakeFlow(ctx, rec.StateHash)
	if err != nil || got.LinkUserID != uid || got.RedirectURI != rec.RedirectURI || got.AppChallenge != rec.AppChallenge || !got.ExpiresAt.Equal(expires) {
		t.Errorf("round trip: %+v %v", got, err)
	}
	if _, err := flows.TakeFlow(ctx, rec.StateHash); !errors.Is(err, ErrBadState) {
		t.Errorf("a flow is single use: %v", err)
	}
	plain := FlowRecord{StateHash: hashOf("state-2"), NonceHash: hashOf("n"), ServerVerifier: "v", AppChallenge: "c", RedirectURI: "r", ExpiresAt: expires}
	_ = flows.SaveFlow(ctx, plain)
	if got, _ := flows.TakeFlow(ctx, plain.StateHash); got.LinkUserID != "" {
		t.Errorf("a sign-in flow has no link user: %q", got.LinkUserID)
	}
}

func TestPGTakeIsAtomicUnderConcurrency(t *testing.T) {
	pool := testdb.New(t)
	flows := NewPGFlows(pool)
	ctx := context.Background()
	uid := insertUser(t, pool, "a@example.test", "", false)
	expires := time.Now().Add(time.Minute)
	_ = flows.SaveFlow(ctx, FlowRecord{StateHash: hashOf("s"), NonceHash: hashOf("n"), ServerVerifier: "v", AppChallenge: "c", RedirectURI: "r", ExpiresAt: expires})
	_ = flows.SaveCode(ctx, CodeRecord{CodeHash: hashOf("code"), UserID: uid, AppChallenge: "c", ExpiresAt: expires})
	const n = 20
	var wg sync.WaitGroup
	var flowWins, codeWins int32
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := flows.TakeFlow(ctx, hashOf("s")); err == nil {
				atomic.AddInt32(&flowWins, 1)
			}
			if _, err := flows.TakeCode(ctx, hashOf("code")); err == nil {
				atomic.AddInt32(&codeWins, 1)
			}
		}()
	}
	wg.Wait()
	if flowWins != 1 || codeWins != 1 {
		t.Errorf("flow wins %d, code wins %d, want exactly one each", flowWins, codeWins)
	}
}

func TestPGDeleteExpiredAndNoProviderTokensAreStored(t *testing.T) {
	pool := testdb.New(t)
	flows := NewPGFlows(pool)
	ctx := context.Background()
	uid := insertUser(t, pool, "a@example.test", "", false)
	now := time.Now()
	_ = flows.SaveFlow(ctx, FlowRecord{StateHash: hashOf("old"), NonceHash: hashOf("n"), ServerVerifier: "v", AppChallenge: "c", RedirectURI: "r", ExpiresAt: now.Add(-time.Minute)})
	_ = flows.SaveFlow(ctx, FlowRecord{StateHash: hashOf("new"), NonceHash: hashOf("n"), ServerVerifier: "v", AppChallenge: "c", RedirectURI: "r", ExpiresAt: now.Add(time.Minute)})
	_ = flows.SaveCode(ctx, CodeRecord{CodeHash: hashOf("oldcode"), UserID: uid, AppChallenge: "c", ExpiresAt: now.Add(-time.Second)})
	n, err := flows.DeleteExpired(ctx, now)
	if err != nil || n != 2 {
		t.Errorf("deleted %d (%v), want 2", n, err)
	}
	if _, err := flows.TakeFlow(ctx, hashOf("new")); err != nil {
		t.Errorf("the live flow must survive: %v", err)
	}
	rows, err := pool.Query(ctx, `SELECT column_name FROM information_schema.columns
		WHERE table_name IN ('oauth_identities', 'oauth_flows', 'login_codes')
		  AND (column_name ILIKE '%token%' OR column_name ILIKE '%refresh%' OR column_name ILIKE '%access%')`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		_ = rows.Scan(&name)
		t.Errorf("column %q suggests a provider token is stored; none may be", name)
	}
}

func TestPGCodesKeepTheirKindAndWhatGoogleProved(t *testing.T) {
	pool := testdb.New(t)
	flows := NewPGFlows(pool)
	ctx := context.Background()
	uid := insertUser(t, pool, "a@example.test", "", false)
	exp := time.Now().Add(time.Minute)
	if err := flows.SaveCode(ctx, CodeRecord{CodeHash: hashOf("link"), UserID: uid, AppChallenge: "c", Kind: "link", Subject: "sub-9", Email: "g@example.test", ExpiresAt: exp}); err != nil {
		t.Fatal(err)
	}
	got, err := flows.TakeCode(ctx, hashOf("link"))
	if err != nil || got.Kind != "link" || got.Subject != "sub-9" || got.Email != "g@example.test" {
		t.Errorf("link code round trip: %+v %v", got, err)
	}
	if err := flows.SaveCode(ctx, CodeRecord{CodeHash: hashOf("login"), UserID: uid, AppChallenge: "c", ExpiresAt: exp}); err != nil {
		t.Fatal(err)
	}
	got, _ = flows.TakeCode(ctx, hashOf("login"))
	if got.Kind != "login" || got.Subject != "" {
		t.Errorf("a login code defaults to kind login without a subject: %+v", got)
	}
	if err := flows.SaveCode(ctx, CodeRecord{CodeHash: hashOf("bad"), UserID: uid, AppChallenge: "c", Kind: "link", ExpiresAt: exp}); err == nil {
		t.Error("a link code without a subject must be refused by the database")
	}
}

func TestPGCreateWithIdentity(t *testing.T) {
	pool := testdb.New(t)
	accounts := NewPGAccounts(pool)
	ctx := context.Background()
	insertUser(t, pool, "taken@example.test", "", false)

	u, err := accounts.CreateWithIdentity(ctx, "google", "fresh@example.test", "sub-fresh")
	if err != nil {
		t.Fatal(err)
	}
	if got, err := accounts.FindByIdentity(ctx, "google", "sub-fresh"); err != nil || got.ID != u.ID {
		t.Fatalf("the new account must be linked: %v %v", got, err)
	}
	var hasPassword bool
	if err := pool.QueryRow(ctx, `SELECT password_hash IS NOT NULL FROM users WHERE id = $1::uuid`, u.ID).Scan(&hasPassword); err != nil || hasPassword {
		t.Errorf("a Google account has no password (NULL): %v %v", hasPassword, err)
	}
	if err := accounts.UnlinkIdentity(ctx, u.ID, "google"); !errors.Is(err, ErrLastMethod) {
		t.Errorf("its only way in cannot be unlinked: %v", err)
	}
	if _, err := accounts.CreateWithIdentity(ctx, "google", "Taken@example.test", "sub-x"); !errors.Is(err, ErrAccountExists) {
		t.Errorf("an email with an account: %v", err)
	}
	if _, err := accounts.CreateWithIdentity(ctx, "google", "other@example.test", "sub-fresh"); !errors.Is(err, ErrIdentityTaken) {
		t.Errorf("an identity that is linked already: %v", err)
	}
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM users WHERE email = 'other@example.test'`).Scan(&n); err != nil || n != 0 {
		t.Errorf("a refused creation leaves no account behind: %d %v", n, err)
	}
	if _, err := pool.Exec(ctx, `UPDATE server_settings SET account_limit = (SELECT count(*) FROM users WHERE disabled_at IS NULL) WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	if _, err := accounts.CreateWithIdentity(ctx, "google", "late@example.test", "sub-late"); !errors.Is(err, ErrAccountLimit) {
		t.Errorf("the account limit holds: %v", err)
	}
}
