//go:build integration

package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/apperr"
	"note/api/internal/testdb"
)

func insertUser(t *testing.T, pool *pgxpool.Pool, email, username string, disabled bool) string {
	t.Helper()
	var id string
	var u any
	if username != "" {
		u = username
	}
	err := pool.QueryRow(context.Background(),
		`INSERT INTO users (email, username, password_hash, disabled_at)
		 VALUES ($1, $2, 'hash', CASE WHEN $3 THEN now() END) RETURNING id`, email, u, disabled).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func TestUsersTableConstraints(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	insertUser(t, pool, "Owner@Example.test", "Owner", false)
	for name, stmt := range map[string]string{
		"duplicate email, different case": `INSERT INTO users (email) VALUES ('owner@example.TEST')`,
		"duplicate username":              `INSERT INTO users (email, username) VALUES ('b@example.test', 'OWNER')`,
		"username with @":                 `INSERT INTO users (email, username) VALUES ('c@example.test', 'a@b')`,
		"empty username":                  `INSERT INTO users (email, username) VALUES ('d@example.test', '')`,
		"email without @":                 `INSERT INTO users (email) VALUES ('not-an-email')`,
		"email too long":                  `INSERT INTO users (email) VALUES ('` + strings.Repeat("a", 320) + `@example.test')`,
	} {
		if _, err := pool.Exec(ctx, stmt); err == nil {
			t.Errorf("%s: the database must refuse it", name)
		}
	}
	// A user without a username is fine, and two such users do not collide.
	insertUser(t, pool, "e@example.test", "", false)
	insertUser(t, pool, "f@example.test", "", false)
}

// Accounts are found by email in any letter case, never by username.
func TestPGAccountsFindByEmailCaseInsensitively(t *testing.T) {
	pool := testdb.New(t)
	accounts := NewPGAccounts(pool)
	ctx := context.Background()
	id := insertUser(t, pool, "Owner@Example.test", "Boss", false)
	for _, email := range []string{"owner@example.test", "OWNER@EXAMPLE.TEST", "Owner@Example.test"} {
		u, err := accounts.FindByEmail(ctx, email)
		if err != nil || u.ID != id || u.PasswordHash != "hash" {
			t.Errorf("FindByEmail(%q) = %v, %v", email, u, err)
		}
	}
	if u, err := accounts.FindByID(ctx, id); err != nil || u.Username != "Boss" {
		t.Errorf("FindByID: %v %v", u, err)
	}
	for _, email := range []string{"boss", "BOSS", "nobody@example.test", "", "00000000-0000-0000-0000-000000000000", strings.Repeat("a", 321)} {
		if _, err := accounts.FindByEmail(ctx, email); !errors.Is(err, ErrUserNotFound) {
			t.Errorf("FindByEmail(%.20q): %v, want ErrUserNotFound", email, err)
		}
	}
	if _, err := accounts.FindByID(ctx, "not-a-uuid"); !errors.Is(err, ErrUserNotFound) {
		t.Errorf("a malformed id must be 'not found', not an error: %v", err)
	}
}

func TestPGAccountsNeverReturnDisabledUsers(t *testing.T) {
	pool := testdb.New(t)
	accounts := NewPGAccounts(pool)
	ctx := context.Background()
	id := insertUser(t, pool, "gone@example.test", "gone", true)
	if _, err := accounts.FindByEmail(ctx, "gone@example.test"); !errors.Is(err, ErrUserNotFound) {
		t.Errorf("FindByEmail returned a disabled user: %v", err)
	}
	if _, err := accounts.FindByID(ctx, id); !errors.Is(err, ErrUserNotFound) {
		t.Errorf("FindByID returned a disabled user: %v", err)
	}
}

// newPGSessionsAt builds the PostgreSQL session store with a random key and the given clock.
func newPGSessionsAt(t *testing.T, pool *pgxpool.Pool, now func() time.Time) (*PGSessions, []byte) {
	t.Helper()
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	s, err := NewPGSessions(pool, key, now)
	if err != nil {
		t.Fatal(err)
	}
	return s, key
}

func newPGHarness(t *testing.T) sessionHarness {
	t.Helper()
	pool := testdb.New(t)
	clock := newTestClock()
	store, key := newPGSessionsAt(t, pool, clock.now)
	tokens, err := NewTokens(key, clock.now)
	if err != nil {
		t.Fatal(err)
	}
	users := 0
	ctx := context.Background()
	return sessionHarness{
		store: store, clock: clock, key: key, tokens: tokens,
		newUser: func(t *testing.T) string {
			users++
			return insertUser(t, pool, fmt.Sprintf("u%d@example.test", users), "", false)
		},
		disable: func(t *testing.T, userID string) {
			if _, err := pool.Exec(ctx, `UPDATE users SET disabled_at = now() WHERE id = $1`, userID); err != nil {
				t.Fatal(err)
			}
		},
		listen: func(t *testing.T) func() (string, bool) { return listen(t, pool) },
		revokeOthers: func(t *testing.T, userID, keep string) error {
			tx, err := pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = tx.Rollback(ctx) }()
			if err := store.RevokeOthersTx(ctx, tx, userID, keep); err != nil {
				return err
			}
			return tx.Commit(ctx)
		},
		reissue: func(t *testing.T, sessionID string) (Pair, error) {
			tx, err := pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = tx.Rollback(ctx) }()
			p, err := store.ReissueTx(ctx, tx, sessionID)
			if err != nil {
				return Pair{}, err
			}
			return p, tx.Commit(ctx)
		},
		salt: func(t *testing.T, sessionID string) []byte {
			var salt []byte
			if err := pool.QueryRow(ctx, `SELECT refresh_salt FROM sessions WHERE id = $1`, sessionID).Scan(&salt); err != nil {
				t.Fatal(err)
			}
			return salt
		},
		dump: func(t *testing.T, sessionID string) string {
			var dump string
			if err := pool.QueryRow(ctx, `SELECT s::text FROM sessions s WHERE id = $1`, sessionID).Scan(&dump); err != nil {
				t.Fatal(err)
			}
			return dump
		},
	}
}

func TestCreateGivesPair(t *testing.T) { caseCreateGivesPair(t, newPGHarness(t)) }
func TestRefreshRotates(t *testing.T)  { caseRefreshRotates(t, newPGHarness(t)) }
func TestRefreshGraceReturnsSamePair(t *testing.T) {
	caseRefreshGraceReturnsSamePair(t, newPGHarness(t))
}
func TestRefreshReuseEndsSession(t *testing.T) { caseRefreshReuseEndsSession(t, newPGHarness(t)) }
func TestRefreshAfter90DaysIdle(t *testing.T)  { caseRefreshAfter90DaysIdle(t, newPGHarness(t)) }
func TestHardCap365Days(t *testing.T)          { caseHardCap365Days(t, newPGHarness(t)) }
func TestAliveAndRevoke(t *testing.T)          { caseAliveAndRevoke(t, newPGHarness(t)) }
func TestRevokeAllAnnounces(t *testing.T)      { caseRevokeAllAnnounces(t, newPGHarness(t)) }
func TestRevokeOthersKeepsOne(t *testing.T)    { caseRevokeOthersKeepsOne(t, newPGHarness(t)) }
func TestReissueRotatesLikeARefresh(t *testing.T) {
	caseReissueRotatesLikeARefresh(t, newPGHarness(t))
}
func TestReissueKeepsTheSessionCap(t *testing.T) { caseReissueKeepsTheSessionCap(t, newPGHarness(t)) }
func TestReissueRefusesADeadSession(t *testing.T) {
	caseReissueRefusesADeadSession(t, newPGHarness(t))
}
func TestRefreshDisabledUser(t *testing.T)   { caseRefreshDisabledUser(t, newPGHarness(t)) }
func TestRefreshRefusesGarbage(t *testing.T) { caseRefreshRefusesGarbage(t, newPGHarness(t)) }

func TestPGSessionsStoreOnlyAHashOfTheRefreshToken(t *testing.T) {
	pool := testdb.New(t)
	sessions, _ := newPGSessionsAt(t, pool, time.Now)
	ctx := context.Background()
	uid := insertUser(t, pool, "a@example.test", "", false)
	p, err := sessions.Create(ctx, uid, "android")
	if err != nil {
		t.Fatal(err)
	}
	var refreshHash, tokenHash []byte
	var label string
	var created, expires, refreshExpires, hardExpires time.Time
	if err := pool.QueryRow(ctx,
		`SELECT refresh_hash, token_hash, client_label, created_at, expires_at, refresh_expires_at, hard_expires_at
		 FROM sessions WHERE id = $1`, p.SessionID).
		Scan(&refreshHash, &tokenHash, &label, &created, &expires, &refreshExpires, &hardExpires); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(p.RefreshToken))
	if string(refreshHash) != string(sum[:]) || label != "android" || tokenHash != nil {
		t.Error("the table must hold SHA-256(refresh token), the label, and no opaque token")
	}
	if !refreshExpires.Equal(p.RefreshExpires) || !hardExpires.Equal(created.Add(365*day)) || !expires.Equal(hardExpires) {
		t.Errorf("stored expiries: refresh %v (answered %v), hard %v, expires_at %v, created %v",
			refreshExpires, p.RefreshExpires, hardExpires, expires, created)
	}
	// After a rotation the previous hash is kept, the token still is not.
	p1, err := sessions.Refresh(ctx, p.RefreshToken)
	if err != nil {
		t.Fatal(err)
	}
	var prev []byte
	var rotation int
	if err := pool.QueryRow(ctx, `SELECT prev_refresh_hash, rotation FROM sessions WHERE id = $1`, p.SessionID).
		Scan(&prev, &rotation); err != nil {
		t.Fatal(err)
	}
	if string(prev) != string(sum[:]) || rotation != 1 {
		t.Errorf("prev_refresh_hash must be the hash of the retired token and rotation 1 (got %d)", rotation)
	}
	var dump string
	if err := pool.QueryRow(ctx, `SELECT s::text FROM sessions s WHERE id = $1`, p.SessionID).Scan(&dump); err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{p.RefreshToken, p1.RefreshToken, strings.TrimPrefix(p1.RefreshToken, "nr_")} {
		if strings.Contains(dump, secret) {
			t.Error("a refresh token must never be stored")
		}
	}
}

func TestPGSessionsTimesAreUTC(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	// The database session runs in another zone; answers are still UTC.
	if _, err := pool.Exec(ctx, `ALTER DATABASE `+currentDB(t, pool)+` SET timezone = 'Asia/Ho_Chi_Minh'`); err != nil {
		t.Fatal(err)
	}
	pool.Reset()
	clock := newTestClock()
	sessions, _ := newPGSessionsAt(t, pool, clock.now)
	uid := insertUser(t, pool, "a@example.test", "", false)
	p, err := sessions.Create(ctx, uid, "")
	if err != nil {
		t.Fatal(err)
	}
	clock.advance(time.Minute)
	p1, err := sessions.Refresh(ctx, p.RefreshToken)
	if err != nil {
		t.Fatal(err)
	}
	p2, err := sessions.Refresh(ctx, p.RefreshToken) // grace replay: expiry read back from the row
	if err != nil {
		t.Fatal(err)
	}
	for _, x := range []time.Time{p.AccessExpires, p.RefreshExpires, p1.AccessExpires, p1.RefreshExpires, p2.RefreshExpires} {
		if x.Location() != time.UTC {
			t.Errorf("%v is not UTC", x)
		}
	}
	if !p2.RefreshExpires.Equal(p1.RefreshExpires) {
		t.Errorf("grace replay expiry %v, want %v", p2.RefreshExpires, p1.RefreshExpires)
	}
}

func currentDB(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	var name string
	if err := pool.QueryRow(context.Background(), `SELECT quote_ident(current_database())`).Scan(&name); err != nil {
		t.Fatal(err)
	}
	return name
}

func TestPGSessionsCreateRefusesAnUnknownOrDisabledUser(t *testing.T) {
	pool := testdb.New(t)
	sessions, _ := newPGSessionsAt(t, pool, time.Now)
	ctx := context.Background()
	if _, err := sessions.Create(ctx, "00000000-0000-0000-0000-000000000000", ""); !errors.Is(err, ErrUserNotFound) {
		t.Errorf("a session for a user that does not exist must be refused: %v", err)
	}
	gone := insertUser(t, pool, "gone@example.test", "", true)
	if _, err := sessions.Create(ctx, gone, ""); !errors.Is(err, ErrUserNotFound) {
		t.Errorf("a session for a disabled user must be refused: %v", err)
	}
}

func TestNewPGSessionsRefusesAShortKey(t *testing.T) {
	if _, err := NewPGSessions(nil, make([]byte, 31), time.Now); err == nil {
		t.Error("a signing key under 32 bytes must be refused")
	}
}

// TestMigration0010EndsOldSessions applies 0001-0009 from the files, stores an old opaque-token
// session, applies 0010 and checks that the old session is revoked.
func TestMigration0010EndsOldSessions(t *testing.T) {
	pool := testdb.NewEmpty(t)
	ctx := context.Background()
	files, err := filepath.Glob(filepath.Join("..", "db", "migrations", "*.sql"))
	if err != nil || len(files) < 10 {
		t.Fatalf("migrations not found: %v %v", files, err)
	}
	sort.Strings(files)
	apply := func(path string) {
		t.Helper()
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, string(raw)); err != nil {
			t.Fatalf("%s: %v", filepath.Base(path), err)
		}
	}
	for _, f := range files {
		if filepath.Base(f) >= "0010" {
			break
		}
		apply(f)
	}
	uid := insertUser(t, pool, "old@example.test", "", false)
	if _, err := pool.Exec(ctx, `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, 'old', now() + interval '1 day')`, uid); err != nil {
		t.Fatal(err)
	}
	apply(filepath.Join("..", "db", "migrations", "0010_refresh_sessions.sql"))
	var live int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM sessions WHERE revoked_at IS NULL`).Scan(&live); err != nil {
		t.Fatal(err)
	}
	if live != 0 {
		t.Errorf("%d old session(s) survived migration 0010", live)
	}
}

func TestEmailShapeAndSessionExpiryConstraints(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	for name, email := range map[string]string{
		"leading space": " a@example.test", "trailing space": "a@example.test ", "inner space": "a b@example.test",
		"two @": "a@b@example.test", "double @": "a@@example.test", "newline": "a@example.test\n",
		"tab": "a\t@example.test", "no local part": "@example.test", "no domain": "a@",
	} {
		if _, err := pool.Exec(ctx, `INSERT INTO users (email) VALUES ($1)`, email); err == nil {
			t.Errorf("%s: %q must be refused", name, email)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO users (email) VALUES ('ok.name+tag@example.test')`); err != nil {
		t.Errorf("a normal address must be accepted: %v", err)
	}
	uid := insertUser(t, pool, "s@example.test", "", false)
	if _, err := pool.Exec(ctx, `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, 'x', now() - interval '1 day')`, uid); err == nil {
		t.Error("a session that expires before it was created must be refused")
	}
}

func TestPGSessionsRevokeAllRunsTheHubCallback(t *testing.T) {
	pool := testdb.New(t)
	sessions, _ := newPGSessionsAt(t, pool, time.Now)
	ctx := context.Background()
	u1 := insertUser(t, pool, "a@example.test", "", false)
	u2 := insertUser(t, pool, "b@example.test", "", false)
	a, _ := sessions.Create(ctx, u1, "")
	b, _ := sessions.Create(ctx, u1, "")
	c, _ := sessions.Create(ctx, u2, "")

	var notified []string
	sessions.OnRevokeAll(func(userID string) { notified = append(notified, userID) })
	if err := sessions.RevokeAll(ctx, u1); err != nil {
		t.Fatal(err)
	}
	for _, p := range []Pair{a, b} {
		if _, err := sessions.Alive(ctx, p.SessionID); !errors.Is(err, apperr.ErrNoSession) {
			t.Errorf("RevokeAll must end every session of the user: %v", err)
		}
	}
	if _, err := sessions.Alive(ctx, c.SessionID); err != nil {
		t.Errorf("another user's session must survive: %v", err)
	}
	if len(notified) != 1 || notified[0] != u1 {
		t.Errorf("the hub must be told once for the user, got %v", notified)
	}
}

func TestPGStoresAcceptUppercaseUUIDsAndRejectMalformedOnes(t *testing.T) {
	pool := testdb.New(t)
	accounts := NewPGAccounts(pool)
	sessions, _ := newPGSessionsAt(t, pool, time.Now)
	ctx := context.Background()
	id := insertUser(t, pool, "a@example.test", "", false)
	upper := strings.ToUpper(id)
	if u, err := accounts.FindByID(ctx, upper); err != nil || u.ID != id {
		t.Errorf("an upper-case uuid must work: %v %v", u, err)
	}
	p, err := sessions.Create(ctx, upper, "")
	if err != nil {
		t.Fatalf("Create with an upper-case uuid: %v", err)
	}
	if got, err := sessions.Alive(ctx, strings.ToUpper(p.SessionID)); err != nil || got != id {
		t.Errorf("Alive with an upper-case session id = %q %v", got, err)
	}
	if err := sessions.RevokeAll(ctx, upper); err != nil {
		t.Errorf("RevokeAll with an upper-case uuid: %v", err)
	}
	for _, bad := range []string{"", "not-a-uuid", id + "x", strings.Repeat("g", 36)} {
		if _, err := accounts.FindByID(ctx, bad); !errors.Is(err, ErrUserNotFound) {
			t.Errorf("FindByID(%q): %v", bad, err)
		}
		if _, err := sessions.Create(ctx, bad, ""); !errors.Is(err, ErrUserNotFound) {
			t.Errorf("Create(%q): %v", bad, err)
		}
		if err := sessions.RevokeAll(ctx, bad); !errors.Is(err, ErrUserNotFound) {
			t.Errorf("RevokeAll(%q): %v", bad, err)
		}
		if _, err := sessions.Alive(ctx, bad); !errors.Is(err, ErrNoSession) {
			t.Errorf("Alive(%q): %v", bad, err)
		}
		if err := sessions.Revoke(ctx, bad); err != nil {
			t.Errorf("Revoke(%q): %v", bad, err)
		}
	}
	// RevokeOthersTx refuses a malformed user or kept session and ends nothing.
	q, _ := sessions.Create(ctx, id, "")
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := sessions.RevokeOthersTx(ctx, tx, "not-a-uuid", q.SessionID); !errors.Is(err, ErrUserNotFound) {
		t.Errorf("RevokeOthersTx with a malformed user: %v", err)
	}
	if err := sessions.RevokeOthersTx(ctx, tx, id, "not-a-uuid"); !errors.Is(err, ErrNoSession) {
		t.Errorf("RevokeOthersTx with a malformed kept session: %v", err)
	}
}

func TestSessionLabelsAreMadeSafe(t *testing.T) {
	pool := testdb.New(t)
	sessions, _ := newPGSessionsAt(t, pool, time.Now)
	ctx := context.Background()
	uid := insertUser(t, pool, "a@example.test", "", false)
	for name, label := range map[string]string{
		"nul byte":       "and\x00roid",
		"invalid utf-8":  "and\xffroid",
		"long multibyte": strings.Repeat("é", 100),
		"control chars":  "a\r\nb\tc",
	} {
		if _, err := sessions.Create(ctx, uid, label); err != nil {
			t.Errorf("%s: a odd label must not fail the sign-in: %v", name, err)
		}
	}
	var stored []string
	rows, _ := pool.Query(ctx, `SELECT coalesce(client_label, '') FROM sessions`)
	for rows.Next() {
		var s string
		_ = rows.Scan(&s)
		stored = append(stored, s)
	}
	for _, s := range stored {
		if len(s) > 64 || strings.ContainsAny(s, "\x00\r\n\t") {
			t.Errorf("stored label %q is not clean", s)
		}
	}
}

func TestARevokeAllCallbackThatPanicsDoesNotBreakTheRevocation(t *testing.T) {
	pool := testdb.New(t)
	sessions, _ := newPGSessionsAt(t, pool, time.Now)
	ctx := context.Background()
	uid := insertUser(t, pool, "a@example.test", "", false)
	p, _ := sessions.Create(ctx, uid, "")
	sessions.OnRevokeAll(func(string) { panic("hub bug") })
	if err := sessions.RevokeAll(ctx, uid); err != nil {
		t.Errorf("a panicking callback must not turn the revocation into an error: %v", err)
	}
	if _, err := sessions.Alive(ctx, p.SessionID); !errors.Is(err, apperr.ErrNoSession) {
		t.Errorf("the session must be revoked: %v", err)
	}
}

// listen opens a separate connection (like the server would) and returns a function that waits
// for the next notification on the revoke channel.
func listen(t *testing.T, pool *pgxpool.Pool) func() (string, bool) {
	t.Helper()
	ctx := context.Background()
	conn, err := pool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Release)
	if _, err := conn.Exec(ctx, "LISTEN "+RevokeChannel); err != nil {
		t.Fatal(err)
	}
	return func() (string, bool) {
		waitCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		n, err := conn.Conn().WaitForNotification(waitCtx)
		if err != nil {
			return "", false
		}
		return n.Payload, true
	}
}

func hashOf(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

// Concurrent refreshes with the same token rotate once: the row lock makes the others wait and
// then take the grace answer, so every caller gets the same new refresh token.
func TestRefreshConcurrentSameTokenRotatesOnce(t *testing.T) {
	pool := testdb.New(t)
	clock := newTestClock()
	sessions, _ := newPGSessionsAt(t, pool, clock.now)
	ctx := context.Background()
	uid := insertUser(t, pool, "a@example.test", "", false)
	p0, err := sessions.Create(ctx, uid, "")
	if err != nil {
		t.Fatal(err)
	}
	clock.advance(time.Minute)
	const n = 8
	got := make([]Pair, n)
	errs := make([]error, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			got[i], errs[i] = sessions.Refresh(ctx, p0.RefreshToken)
		}(i)
	}
	wg.Wait()
	for i := 0; i < n; i++ {
		if errs[i] != nil {
			t.Fatalf("refresh %d: %v", i, errs[i])
		}
		if got[i].RefreshToken != got[0].RefreshToken || got[i].RefreshToken == p0.RefreshToken {
			t.Fatalf("refresh %d answered a different token", i)
		}
	}
	var rotation int
	if err := pool.QueryRow(ctx, `SELECT rotation FROM sessions WHERE id = $1`, p0.SessionID).Scan(&rotation); err != nil {
		t.Fatal(err)
	}
	if rotation != 1 {
		t.Errorf("rotation = %d, want 1", rotation)
	}
}

func TestRefreshOldTokenEndsSession(t *testing.T) {
	caseRefreshOldTokenEndsSession(t, newPGHarness(t))
}

func TestRefreshOldTokenWithinGraceEndsSession(t *testing.T) {
	caseRefreshOldTokenWithinGraceEndsSession(t, newPGHarness(t))
}

// Every retired refresh token is kept as a hash in refresh_retired, never in clear.
func TestPGSessionsKeepRetiredHashesOnly(t *testing.T) {
	pool := testdb.New(t)
	clock := newTestClock()
	sessions, _ := newPGSessionsAt(t, pool, clock.now)
	ctx := context.Background()
	uid := insertUser(t, pool, "a@example.test", "", false)
	p0, _ := sessions.Create(ctx, uid, "")
	clock.advance(time.Minute)
	p1, err := sessions.Refresh(ctx, p0.RefreshToken)
	if err != nil {
		t.Fatal(err)
	}
	clock.advance(time.Minute)
	if _, err := sessions.Refresh(ctx, p1.RefreshToken); err != nil {
		t.Fatal(err)
	}
	rows, err := pool.Query(ctx, `SELECT hash, retired_at, r::text FROM refresh_retired r WHERE session_id = $1 ORDER BY retired_at`, p0.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var hashes [][]byte
	for rows.Next() {
		var h []byte
		var at time.Time
		var dump string
		if err := rows.Scan(&h, &at, &dump); err != nil {
			t.Fatal(err)
		}
		for _, secret := range []string{p0.RefreshToken, p1.RefreshToken, strings.TrimPrefix(p0.RefreshToken, "nr_"), strings.TrimPrefix(p1.RefreshToken, "nr_")} {
			if strings.Contains(dump, secret) {
				t.Fatal("a retired refresh token is stored in clear")
			}
		}
		hashes = append(hashes, h)
	}
	if len(hashes) != 2 || string(hashes[0]) != string(hashOf(p0.RefreshToken)) || string(hashes[1]) != string(hashOf(p1.RefreshToken)) {
		t.Errorf("refresh_retired must hold SHA-256 of each retired token in order, got %d row(s)", len(hashes))
	}
}

// ReissueTx works inside the caller's transaction: rolled back, the old refresh token is still the
// current one and no token was retired.
func TestReissueTxRollsBackWithItsTransaction(t *testing.T) {
	pool := testdb.New(t)
	clock := newTestClock()
	store, _ := newPGSessionsAt(t, pool, clock.now)
	ctx := context.Background()
	uid := insertUser(t, pool, "reissue@example.test", "", false)
	p0, err := store.Create(ctx, uid, "android")
	if err != nil {
		t.Fatal(err)
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.ReissueTx(ctx, tx, p0.SessionID); err != nil {
		t.Fatal(err)
	}
	if err := tx.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	var retired int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM refresh_retired WHERE session_id = $1`, p0.SessionID).Scan(&retired); err != nil || retired != 0 {
		t.Fatalf("a rolled back reissue retired %d token(s) (%v)", retired, err)
	}
	clock.advance(time.Minute)
	p1, err := store.Refresh(ctx, p0.RefreshToken)
	if err != nil || p1.RefreshToken == p0.RefreshToken {
		t.Fatalf("the old token must still be the current one: %+v, %v", p1, err)
	}
}

func countSessions(t *testing.T, pool *pgxpool.Pool, userID string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM sessions WHERE user_id = $1`, userID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// CreateForPassword starts a session only while the stored hash is still the one that was verified.
func TestCreateForPasswordNeedsTheVerifiedHash(t *testing.T) {
	pool := testdb.New(t)
	store, _ := newPGSessionsAt(t, pool, time.Now)
	ctx := context.Background()
	uid := insertUser(t, pool, "cfp@example.test", "", false) // its hash is 'hash'

	if p, err := store.CreateForPassword(ctx, uid, "android", "hash"); err != nil || p.SessionID == "" {
		t.Fatalf("the verified hash: %+v, %v", p, err)
	}
	if _, err := store.CreateForPassword(ctx, uid, "android", "some other hash"); !errors.Is(err, ErrPasswordChanged) {
		t.Errorf("a stale hash: %v, want ErrPasswordChanged", err)
	}
	if _, err := store.CreateForPassword(ctx, uid, "android", ""); !errors.Is(err, ErrPasswordChanged) {
		t.Errorf("an empty hash: %v", err)
	}
	if n := countSessions(t, pool, uid); n != 1 {
		t.Errorf("sessions = %d, want 1 (a refused sign-in leaves no row)", n)
	}
	// Create (Google: no password involved) is unchanged.
	if _, err := store.Create(ctx, uid, "android"); err != nil {
		t.Errorf("Create: %v", err)
	}
	// The hash changes: the old one is refused, the new one accepted.
	if _, err := pool.Exec(ctx, `UPDATE users SET password_hash = 'new hash' WHERE id = $1`, uid); err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateForPassword(ctx, uid, "android", "hash"); !errors.Is(err, ErrPasswordChanged) {
		t.Errorf("the old hash after a change: %v", err)
	}
	if _, err := store.CreateForPassword(ctx, uid, "android", "new hash"); err != nil {
		t.Errorf("the new hash: %v", err)
	}
	// A disabled account gets no session either, and a malformed or unknown user.
	if _, err := pool.Exec(ctx, `UPDATE users SET disabled_at = now() WHERE id = $1`, uid); err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateForPassword(ctx, uid, "android", "new hash"); !errors.Is(err, ErrPasswordChanged) {
		t.Errorf("a disabled account: %v", err)
	}
	if _, err := store.CreateForPassword(ctx, "not-a-uuid", "android", "x"); !errors.Is(err, ErrUserNotFound) {
		t.Errorf("a malformed user id: %v", err)
	}
}

// waitForLockWait polls until some other backend is waiting on a lock.
func waitForLockWait(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		var waiting int
		if err := pool.QueryRow(context.Background(),
			`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting > 0 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("no backend is waiting on a lock")
}

// A password change that has updated the hash but not yet committed holds the row: a sign-in that
// verified the old hash waits for it, then sees the new hash and gets no session. Without the
// lock (FOR SHARE) the insert would run at once, see the old hash, and the session would survive
// the change's end-the-other-sessions statement.
func TestCreateForPasswordWaitsForAnUncommittedChange(t *testing.T) {
	pool := testdb.New(t)
	store, _ := newPGSessionsAt(t, pool, time.Now)
	ctx := context.Background()
	uid := insertUser(t, pool, "race@example.test", "", false)

	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE users SET password_hash = 'new hash' WHERE id = $1`, uid); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := store.CreateForPassword(ctx, uid, "android", "hash")
		done <- err
	}()
	waitForLockWait(t, pool)
	select {
	case err := <-done:
		t.Fatalf("the sign-in must wait for the uncommitted change, it returned %v", err)
	default:
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, ErrPasswordChanged) {
		t.Fatalf("after the change commits the sign-in must be refused: %v", err)
	}
	if n := countSessions(t, pool, uid); n != 0 {
		t.Errorf("sessions = %d, want 0", n)
	}
}

// ChangePassword with a hash that is no longer the stored one changes nothing.
func TestChangePasswordRefusesAStaleOldHash(t *testing.T) {
	pool := testdb.New(t)
	store, _ := newPGSessionsAt(t, pool, time.Now)
	ctx := context.Background()
	uid := insertUser(t, pool, "stale@example.test", "", false) // hash 'hash'
	keep, other := mustCreateOn(t, store, uid), mustCreateOn(t, store, uid)

	_, err := ChangePassword(ctx, pool, store, uid, keep.SessionID, "a stale hash", "brand new hash")
	if !errors.Is(err, ErrPasswordChanged) {
		t.Fatalf("a stale old hash: %v, want ErrPasswordChanged", err)
	}
	var stored string
	if err := pool.QueryRow(ctx, `SELECT password_hash FROM users WHERE id = $1`, uid).Scan(&stored); err != nil || stored != "hash" {
		t.Errorf("the stored hash = %q (%v), want it unchanged", stored, err)
	}
	for _, p := range []Pair{keep, other} {
		if got, err := store.Alive(ctx, p.SessionID); err != nil || got != uid {
			t.Errorf("session %s must stay alive: %q %v", p.SessionID, got, err)
		}
	}
	var retired int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM refresh_retired WHERE session_id = $1`, keep.SessionID).Scan(&retired); err != nil || retired != 0 {
		t.Errorf("the refused change rotated the session (%d retired, %v)", retired, err)
	}
	// With the true hash it works, and a second use of the same (now stale) hash is refused.
	if _, err := ChangePassword(ctx, pool, store, uid, keep.SessionID, "hash", "brand new hash"); err != nil {
		t.Fatalf("the true hash: %v", err)
	}
	if _, err := ChangePassword(ctx, pool, store, uid, keep.SessionID, "hash", "another hash"); !errors.Is(err, ErrPasswordChanged) {
		t.Errorf("replaying the old hash: %v", err)
	}
	if _, err := store.Alive(ctx, other.SessionID); !errors.Is(err, ErrNoSession) {
		t.Errorf("the other session must have ended: %v", err)
	}
}

func mustCreateOn(t *testing.T, store *PGSessions, uid string) Pair {
	t.Helper()
	p, err := store.Create(context.Background(), uid, "android")
	if err != nil {
		t.Fatal(err)
	}
	return p
}
