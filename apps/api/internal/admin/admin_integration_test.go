//go:build integration

package admin

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"note/api/internal/audit"
	"note/api/internal/auth"
	"note/api/internal/testdb"
)

const goodPassword = "correct horse battery"

func countUsers(t *testing.T, e *Env) int {
	t.Helper()
	var n int
	if err := e.Pool.QueryRow(context.Background(), `SELECT count(*) FROM users`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func newEnv(t *testing.T) (*Env, *bytes.Buffer) {
	t.Helper()
	pool := testdb.New(t)
	var out bytes.Buffer
	return &Env{Pool: pool, Audit: audit.New(&out)}, &out
}

// sessionsOn is the server's session store on the same database (the operator commands have no
// signing key and use none).
func sessionsOn(t *testing.T, e *Env) *auth.PGSessions {
	t.Helper()
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	sessions, err := auth.NewPGSessions(e.Pool, key, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	return sessions
}

func TestBootstrapCreatesTheFirstAccountOnce(t *testing.T) {
	e, out := newEnv(t)
	ctx := context.Background()
	id, err := Bootstrap(ctx, e, "Owner@Example.test", goodPassword)
	if err != nil || id == "" {
		t.Fatalf("bootstrap: %q %v", id, err)
	}
	var hash string
	if err := e.Pool.QueryRow(ctx, `SELECT password_hash FROM users WHERE id::text = $1`, id).Scan(&hash); err != nil {
		t.Fatal(err)
	}
	if !auth.CheckPassword(hash, goodPassword) || strings.Contains(hash, goodPassword) {
		t.Error("the stored value must be a bcrypt hash of the password")
	}
	if !strings.Contains(out.String(), `"audit_event":"account_bootstrapped"`) || !strings.Contains(out.String(), id) {
		t.Errorf("an audit line with the user id is expected: %s", out)
	}
	for _, leaked := range []string{goodPassword, "Owner@Example.test", hash} {
		if strings.Contains(out.String(), leaked) {
			t.Errorf("the audit output leaked %q", leaked)
		}
	}
	if _, err := Bootstrap(ctx, e, "second@example.test", goodPassword); !errors.Is(err, ErrAlreadyBootstrapped) {
		t.Errorf("a second bootstrap must be refused, got %v", err)
	}
	if n := countUsers(t, e); n != 1 {
		t.Errorf("users = %d, want 1", n)
	}
}

func TestSimultaneousBootstrapsCreateExactlyOneAccount(t *testing.T) {
	e, _ := newEnv(t)
	const n = 8
	var wg sync.WaitGroup
	results := make(chan error, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, err := Bootstrap(context.Background(), e, fmt.Sprintf("owner%d@example.test", i), goodPassword)
			results <- err
		}(i)
	}
	wg.Wait()
	close(results)
	ok, refused := 0, 0
	for err := range results {
		switch {
		case err == nil:
			ok++
		case errors.Is(err, ErrAlreadyBootstrapped):
			refused++
		default:
			t.Errorf("unexpected error: %v", err)
		}
	}
	if ok != 1 || refused != n-1 || countUsers(t, e) != 1 {
		t.Errorf("ok=%d refused=%d users=%d, want 1, %d, 1", ok, refused, countUsers(t, e), n-1)
	}
}

func TestBootstrapValidatesInputAndLeavesNothingBehind(t *testing.T) {
	e, out := newEnv(t)
	ctx := context.Background()
	cases := map[string][2]string{
		"bad email":        {"not-an-email", goodPassword},
		"two @":            {"a@b@example.test", goodPassword},
		"space in email":   {"a b@example.test", goodPassword},
		"email too long":   {strings.Repeat("a", 310) + "@example.test", goodPassword},
		"short password":   {"a@example.test", "short"},
		"empty password":   {"a@example.test", ""},
		"73-byte password": {"a@example.test", strings.Repeat("a", 73)},
	}
	for name, in := range cases {
		if _, err := Bootstrap(ctx, e, in[0], in[1]); err == nil {
			t.Errorf("%s: expected an error", name)
		} else if in[1] != "" && strings.Contains(err.Error(), in[1]) {
			t.Errorf("%s: the error echoes the password", name)
		}
	}
	if n := countUsers(t, e); n != 0 {
		t.Errorf("%d users were created by invalid input", n)
	}
	if out.Len() != 0 {
		t.Errorf("failed bootstraps must not write audit lines: %s", out)
	}
}

// The account is found by its email only (any letter case), never by a username, and every
// session of it ends.
func TestResetPasswordByEmail(t *testing.T) {
	e, out := newEnv(t)
	ctx := context.Background()
	sessions := sessionsOn(t, e)
	id, err := Bootstrap(ctx, e, "owner@example.test", goodPassword)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.Pool.Exec(ctx, `UPDATE users SET username = 'boss' WHERE id = $1::uuid`, id); err != nil {
		t.Fatal(err) // an account from before P3a may still have a username
	}
	t1, _ := sessions.Create(ctx, id, "")
	t2, _ := sessions.Create(ctx, id, "")
	out.Reset()

	const newPassword = "an entirely different one"
	passwordIs := func(want string) bool {
		var hash string
		_ = e.Pool.QueryRow(ctx, `SELECT password_hash FROM users WHERE id::text = $1`, id).Scan(&hash)
		return auth.CheckPassword(hash, want)
	}
	for _, username := range []string{"boss", "BOSS"} {
		if err := ResetPassword(ctx, e, username, newPassword); !errors.Is(err, auth.ErrUserNotFound) {
			t.Errorf("reset by the username %q: %v, want ErrUserNotFound", username, err)
		}
	}
	if !passwordIs(goodPassword) || out.Len() != 0 {
		t.Fatal("a username must change nothing")
	}
	for _, p := range []auth.Pair{t1, t2} {
		if _, err := sessions.Alive(ctx, p.SessionID); err != nil {
			t.Fatal("a username must end no session")
		}
	}

	if err := ResetPassword(ctx, e, "Owner@Example.TEST", newPassword); err != nil {
		t.Fatal(err)
	}
	if !passwordIs(newPassword) || passwordIs(goodPassword) {
		t.Error("the password must be the new one")
	}
	for _, p := range []auth.Pair{t1, t2} {
		if _, err := sessions.Alive(ctx, p.SessionID); !errors.Is(err, auth.ErrNoSession) {
			t.Errorf("every session must end after a reset: %v", err)
		}
		if _, err := sessions.Refresh(ctx, p.RefreshToken); !errors.Is(err, auth.ErrNoSession) {
			t.Errorf("the refresh token must die with its session: %v", err)
		}
	}
	if !strings.Contains(out.String(), `"audit_event":"password_reset"`) || strings.Contains(out.String(), newPassword) {
		t.Errorf("audit: %s", out)
	}
	if err := ResetPassword(ctx, e, "nobody@example.test", newPassword); !errors.Is(err, auth.ErrUserNotFound) {
		t.Errorf("unknown account: %v", err)
	}
	if err := ResetPassword(ctx, e, "owner@example.test", "short"); err == nil {
		t.Error("a short password must be refused")
	}

	// The command line takes --email; --identifier is gone.
	var stdout, stderr bytes.Buffer
	if code := Run(ctx, e, []string{"reset-password", "--identifier", "owner@example.test"}, strings.NewReader(goodPassword+"\n"), &stdout, &stderr); code == 0 {
		t.Error("--identifier must be refused")
	}
	if !passwordIs(newPassword) {
		t.Error("a refused command must change nothing")
	}
	if code := Run(ctx, e, []string{"reset-password", "--email", "owner@example.test"}, strings.NewReader(goodPassword+"\n"), &stdout, &stderr); code != 0 {
		t.Errorf("reset-password --email: exit %d, %s", code, stderr.String())
	}
	if !passwordIs(goodPassword) {
		t.Error("reset-password --email must set the password read from stdin")
	}
}

func TestResetPasswordAnnouncesTheRevocationToOtherProcesses(t *testing.T) {
	e, _ := newEnv(t)
	ctx := context.Background()
	id, _ := Bootstrap(ctx, e, "owner@example.test", goodPassword)
	_, _ = sessionsOn(t, e).Create(ctx, id, "")

	conn, err := e.Pool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	if _, err := conn.Exec(ctx, "LISTEN "+auth.RevokeChannel); err != nil {
		t.Fatal(err)
	}
	if err := ResetPassword(ctx, e, "owner@example.test", "an entirely different one"); err != nil {
		t.Fatal(err)
	}
	waitCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	n, err := conn.Conn().WaitForNotification(waitCtx)
	if err != nil || !strings.Contains(n.Payload, id) {
		t.Errorf("the server (another process) must hear about a CLI reset: %v %v", n, err)
	}
}

func TestResetIsAllOrNothing(t *testing.T) {
	e, _ := newEnv(t)
	ctx := context.Background()
	id, _ := Bootstrap(ctx, e, "owner@example.test", goodPassword)
	sessions := sessionsOn(t, e)
	pair, _ := sessions.Create(ctx, id, "")
	// Make the session revocation fail inside the transaction: the password change must roll back.
	if _, err := e.Pool.Exec(ctx, `CREATE FUNCTION fail_revoke() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$;
		CREATE TRIGGER fail_revoke BEFORE UPDATE ON sessions FOR EACH ROW EXECUTE FUNCTION fail_revoke()`); err != nil {
		t.Fatal(err)
	}
	if err := ResetPassword(ctx, e, "owner@example.test", "an entirely different one"); err == nil {
		t.Fatal("the reset must fail when the sessions cannot be ended")
	}
	var hash string
	_ = e.Pool.QueryRow(ctx, `SELECT password_hash FROM users WHERE id::text = $1`, id).Scan(&hash)
	if !auth.CheckPassword(hash, goodPassword) {
		t.Error("the old password must still work: the change was rolled back")
	}
	if _, err := sessions.Alive(ctx, pair.SessionID); err != nil {
		t.Errorf("the session must be untouched after a failed reset: %v", err)
	}
}

func TestDisabledAccountsAreNotBootstrappedOverOrReset(t *testing.T) {
	e, _ := newEnv(t)
	ctx := context.Background()
	if _, err := e.Pool.Exec(ctx, `INSERT INTO users (email, username, password_hash, disabled_at) VALUES ('gone@example.test', 'gone', 'x', now())`); err != nil {
		t.Fatal(err)
	}
	if _, err := Bootstrap(ctx, e, "new@example.test", goodPassword); !errors.Is(err, ErrAlreadyBootstrapped) {
		t.Errorf("bootstrap is for an empty system only: %v", err)
	}
	if err := ResetPassword(ctx, e, "gone@example.test", goodPassword); !errors.Is(err, auth.ErrUserNotFound) {
		t.Errorf("a disabled account cannot be reset: %v", err)
	}
}

func TestRunKeepsHumanOutputAndAuditLinesOnSeparateStreams(t *testing.T) {
	e, audits := newEnv(t)
	var stdout, stderr bytes.Buffer
	code := Run(context.Background(), e, []string{"bootstrap", "--email", "owner@example.test"},
		strings.NewReader(goodPassword+"\n"), &stdout, &stderr)
	if code != 0 || !strings.Contains(stdout.String(), "created the first account") || strings.Contains(stdout.String(), `"audit_event"`) {
		t.Errorf("code %d, stdout %q: audit JSON must not be mixed into stdout", code, stdout.String())
	}
	if !strings.Contains(audits.String(), "account_bootstrapped") {
		t.Errorf("the audit line goes to the audit stream: %q", audits.String())
	}
	if strings.Contains(stdout.String()+stderr.String()+audits.String(), goodPassword) {
		t.Error("the password appeared in output")
	}
	code = Run(context.Background(), e, []string{"bootstrap", "--email", "again@example.test"}, strings.NewReader(goodPassword+"\n"), &stdout, &stderr)
	if code != 1 {
		t.Errorf("a refused bootstrap exits 1, got %d", code)
	}
	if code := Run(context.Background(), e, nil, strings.NewReader(""), &stdout, &stderr); code != 2 {
		t.Errorf("no command exits 2, got %d", code)
	}
	if code := Run(context.Background(), e, []string{"reset-password", "--email", "nobody@example.test"}, strings.NewReader(goodPassword+"\n"), &stdout, &stderr); code != 1 {
		t.Errorf("an unknown account exits 1, got %d", code)
	}
}
