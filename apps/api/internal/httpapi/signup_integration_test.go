//go:build integration

package httpapi_test

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"sync"
	"testing"

	"note/api/internal/apitest"
	"note/api/internal/mail"
)

// mailbox stands in for the mail service.
type mailbox struct {
	mu   sync.Mutex
	got  []mail.Message
	fail bool
}

func (m *mailbox) Send(_ context.Context, msg mail.Message) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.fail {
		return errors.New("mail: recipient: refused")
	}
	m.got = append(m.got, msg)
	return nil
}

// last waits for the emails on their way and returns the newest one and how many there are.
func (e authEnv) last(t *testing.T) (mail.Message, int) {
	t.Helper()
	e.signup.Wait()
	e.mailbox.mu.Lock()
	defer e.mailbox.mu.Unlock()
	if len(e.mailbox.got) == 0 {
		return mail.Message{}, 0
	}
	return e.mailbox.got[len(e.mailbox.got)-1], len(e.mailbox.got)
}

var linkShape = regexp.MustCompile(`https://notes\.example\.test/#/(confirm|reset)/([A-Za-z0-9_-]{43})\n`)

func tokenOf(t *testing.T, m mail.Message, kind string) string {
	t.Helper()
	got := linkShape.FindStringSubmatch(m.Text)
	if got == nil || got[1] != kind {
		t.Fatalf("no %s link in %q", kind, m.Text)
	}
	return got[2]
}

func (e authEnv) post(path string, body map[string]string) apitest.Response {
	return e.client.Do("POST", path, body)
}

const chosenPassword = "a brand new password"

func TestSigningUpByEmailCreatesTheAccountOnlyWithTheLink(t *testing.T) {
	e := newAuthEnv(t)
	resp := e.post("/v1/auth/sign-up", map[string]string{"email": " Carol@example.test ", "language": "vi"})
	if resp.Status != 202 || len(resp.Body) != 0 {
		t.Fatalf("request: %d %s", resp.Status, resp.Body)
	}
	m, n := e.last(t)
	if n != 1 || m.To != "Carol@example.test" || !strings.Contains(m.Subject, "Tạo tài khoản") {
		t.Fatalf("mail: %d %+v", n, m)
	}
	token := tokenOf(t, m, "confirm")
	var users int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM users`).Scan(&users)
	if users != 1 {
		t.Fatalf("an account exists before the address is proven: %d", users)
	}
	var stored int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM email_tokens WHERE encode(token_hash, 'escape') LIKE '%' || $1 || '%'`, token).Scan(&stored)
	if stored != 0 {
		t.Error("the link's secret is stored in clear")
	}
	// a weak password is refused and the link stays usable
	if r := e.client.DoUnchecked("POST", "/v1/auth/sign-up/confirm", map[string]string{"token": token, "password": "short"}); r.Status != 400 {
		t.Errorf("weak password: %d", r.Status)
	}
	// a reset link's route does not take it
	if r := e.post("/v1/auth/reset/confirm", map[string]string{"token": token, "password": chosenPassword}); r.Status != 404 {
		t.Errorf("sign-up link used as a reset link: %d", r.Status)
	}
	r := e.post("/v1/auth/sign-up/confirm", map[string]string{"token": token, "password": chosenPassword})
	if r.Status != 201 || !strings.Contains(string(r.Body), "access_token") {
		t.Fatalf("confirm: %d %s", r.Status, r.Body)
	}
	if r := e.post("/v1/auth/login", map[string]string{"email": "carol@example.test", "password": chosenPassword}); r.Status != 200 {
		t.Errorf("sign in with the new account: %d", r.Status)
	}
	if r := e.post("/v1/auth/sign-up/confirm", map[string]string{"token": token, "password": chosenPassword}); r.Status != 404 || errCode(t, r) != "email_link_invalid" {
		t.Errorf("the link worked twice: %d %s", r.Status, r.Body)
	}
	if strings.Contains(e.auditOut.String(), "carol") || !strings.Contains(e.auditOut.String(), "account_created") {
		t.Errorf("audit: %s", e.auditOut.String())
	}
}

func TestTheAnswerNeverSaysWhetherAnAddressHasAnAccount(t *testing.T) {
	e := newAuthEnv(t)
	addUser(t, e.pool, "gone@example.test", "gone", ownerPassword, true)
	for _, path := range []string{"/v1/auth/sign-up", "/v1/auth/reset"} {
		known := e.post(path, map[string]string{"email": "owner@example.test"})
		unknown := e.post(path, map[string]string{"email": "nobody@example.test"})
		off := e.post(path, map[string]string{"email": "gone@example.test"})
		if known.Status != 202 || unknown.Status != 202 || off.Status != 202 || string(known.Body) != string(unknown.Body) {
			t.Errorf("%s: %d %d %d", path, known.Status, unknown.Status, off.Status)
		}
	}
	e.signup.Wait()
	to := map[string]string{}
	for _, m := range e.mailbox.got {
		to[m.To] += m.Subject + "|"
	}
	// the owner is told of the account and gets a reset link; the unknown address only a sign-up
	// link; the disabled account nothing
	if strings.Count(to["owner@example.test"], "|") != 2 || strings.Count(to["nobody@example.test"], "|") != 1 || to["gone@example.test"] != "" {
		t.Errorf("mails: %v", to)
	}
	if r := e.post("/v1/auth/sign-up", map[string]string{"email": "not an address"}); r.Status != 400 {
		t.Errorf("no address: %d", r.Status)
	}
	if r := e.post("/v1/auth/reset", map[string]string{"email": "x@y.z>,<a@b.c"}); r.Status != 400 {
		t.Errorf("a second recipient was accepted: %d", r.Status)
	}
}

func TestAResetLinkChangesThePasswordAndEndsEverySession(t *testing.T) {
	e := newAuthEnv(t)
	who := tokenFor(t, e, "owner@example.test", ownerPassword)
	for range 2 {
		if r := e.post("/v1/auth/reset", map[string]string{"email": "OWNER@example.test"}); r.Status != 202 {
			t.Fatalf("request: %d", r.Status)
		}
		e.signup.Wait()
	}
	first, second := tokenOf(t, e.mailbox.got[0], "reset"), tokenOf(t, e.mailbox.got[1], "reset")
	if r := e.post("/v1/auth/reset/confirm", map[string]string{"token": first, "password": chosenPassword}); r.Status != 204 {
		t.Fatalf("confirm: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("GET", "/v1/me", nil, who...); r.Status != 401 {
		t.Errorf("an old session lives on: %d", r.Status)
	}
	if r := e.post("/v1/auth/login", map[string]string{"email": "owner@example.test", "password": ownerPassword}); r.Status != 401 {
		t.Errorf("the old password works: %d", r.Status)
	}
	if r := e.post("/v1/auth/login", map[string]string{"email": "owner@example.test", "password": chosenPassword}); r.Status != 200 {
		t.Errorf("the new password: %d", r.Status)
	}
	if r := e.post("/v1/auth/reset/confirm", map[string]string{"token": second, "password": chosenPassword + "2"}); r.Status != 404 {
		t.Errorf("another link outlived the reset: %d", r.Status)
	}
	// an expired link
	e.post("/v1/auth/reset", map[string]string{"email": "owner@example.test"})
	m, _ := e.last(t)
	if _, err := e.pool.Exec(context.Background(), `UPDATE email_tokens SET expires_at = now()`); err != nil {
		t.Fatal(err)
	}
	if r := e.post("/v1/auth/reset/confirm", map[string]string{"token": tokenOf(t, m, "reset"), "password": chosenPassword}); r.Status != 404 {
		t.Errorf("an expired link works: %d", r.Status)
	}
	if n, err := e.signup.DeleteExpired(context.Background()); err != nil || n != 1 {
		t.Errorf("cleanup: %d %v", n, err)
	}
	// the fourth email to one address within the hour is refused
	if r := e.post("/v1/auth/reset", map[string]string{"email": "owner@example.test"}); r.Status != 429 {
		t.Errorf("no limit per address: %d", r.Status)
	}
}

func TestSignUpKeepsTheAccountLimit(t *testing.T) {
	e := newAuthEnv(t)
	ctx := context.Background()
	if err := e.teams.SetAccountLimit(ctx, 2); err != nil {
		t.Fatal(err)
	}
	var tokens []string
	for _, who := range []string{"carol@example.test", "dave@example.test"} {
		e.post("/v1/auth/sign-up", map[string]string{"email": who})
		m, _ := e.last(t)
		tokens = append(tokens, tokenOf(t, m, "confirm"))
	}
	status := make([]int, 2)
	var wg sync.WaitGroup
	for i, tok := range tokens {
		wg.Add(1)
		go func() {
			defer wg.Done()
			status[i] = e.post("/v1/auth/sign-up/confirm", map[string]string{"token": tok, "password": chosenPassword}).Status
		}()
	}
	wg.Wait()
	if status[0]+status[1] != 201+409 {
		t.Errorf("one of two fits: %v", status)
	}
	if r := e.post("/v1/auth/sign-up", map[string]string{"email": "erin@example.test"}); r.Status != 409 || errCode(t, r) != "account_limit_reached" {
		t.Errorf("a full server: %d %s", r.Status, r.Body)
	}
	var o struct {
		SignUp bool `json:"sign_up"`
		Reset  bool `json:"password_reset"`
	}
	e.client.Do("GET", "/v1/auth/options", nil).JSON(t, &o)
	if !o.SignUp || !o.Reset {
		t.Errorf("options: %+v", o)
	}
}

func TestAPhoneIsRegisteredForItsSession(t *testing.T) {
	e := newAuthEnv(t)
	who := tokenFor(t, e, "owner@example.test", ownerPassword)
	body := map[string]string{"token": "ExponentPushToken[abcdefghij0123456789]", "platform": "android", "language": "vi"}
	if r := e.client.Do("PUT", "/v1/push/phone", body, who...); r.Status != 204 {
		t.Fatalf("register: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("PUT", "/v1/push/phone", map[string]string{"token": "abc", "platform": "ios"}, who...); r.Status != 400 {
		t.Errorf("a bad token: %d", r.Status)
	}
	if r := e.client.Do("PUT", "/v1/push/phone", body); r.Status != 401 {
		t.Errorf("signed out: %d", r.Status)
	}
	if r := e.client.Do("POST", "/v1/push/phone/remove", map[string]string{"token": body["token"]}, who...); r.Status != 204 {
		t.Errorf("remove: %d", r.Status)
	}
	var n int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM push_devices`).Scan(&n)
	if n != 0 {
		t.Errorf("still registered: %d", n)
	}
}
