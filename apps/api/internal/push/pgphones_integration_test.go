//go:build integration

package push

import (
	"context"
	"testing"

	"note/api/internal/testdb"
)

func TestPhonesAreClaimedOnceAndOnlyWhileTheirSessionLives(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	var user, session string
	if err := pool.QueryRow(ctx, `INSERT INTO users (email) VALUES ('alice@example.test') RETURNING id::text`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1::uuid, '\x01', now() + interval '1 day') RETURNING id::text`, user).Scan(&session); err != nil {
		t.Fatal(err)
	}
	change := func(kind string) {
		t.Helper()
		exec(`INSERT INTO user_items (user_id, kind, id, data, deleted, seq) VALUES ($1::uuid, $2, gen_random_uuid(), '{}', false, nextval('user_items_seq'))`, user, kind)
	}
	change("task") // before the phone is registered: it has it already
	s := NewPGStore(pool)
	phone := Phone{Token: "ExponentPushToken[abcdefghijklmnop]", Platform: "android", Language: "vi"}
	if err := s.SavePhone(ctx, user, session, phone); err != nil {
		t.Fatal(err)
	}
	wakes := func() int {
		t.Helper()
		w, err := s.ClaimWakes(ctx, wakeEvery)
		if err != nil {
			t.Fatal(err)
		}
		if len(w) > 0 && w[0] != phone {
			t.Errorf("claimed %+v", w[0])
		}
		return len(w)
	}
	if wakes() != 0 {
		t.Error("woken for something it has")
	}
	change("pin")
	if wakes() != 0 {
		t.Error("woken for a pin")
	}
	change("task")
	if a, b := wakes(), wakes(); a != 1 || b != 0 {
		t.Errorf("claimed %d then %d times", a, b)
	}
	change("reminder")
	if wakes() != 0 {
		t.Error("woken twice within a minute")
	}
	exec(`UPDATE push_devices SET woken_at = now() - interval '2 minutes'`)
	if wakes() != 1 {
		t.Error("the change made meanwhile was forgotten")
	}
	exec(`UPDATE push_devices SET woken_at = now() - interval '2 minutes'`)
	if err := s.Unclaim(ctx, []string{phone.Token}); err != nil || wakes() != 1 {
		t.Errorf("a failed wake is not tried again: %v", err)
	}

	notice := func() {
		t.Helper()
		exec(`INSERT INTO notices (user_id, kind, payload, created_at) VALUES ($1::uuid, 'mentioned', '{}', clock_timestamp())`, user)
	}
	notices := func() int {
		t.Helper()
		n, err := s.ClaimNotices(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return len(n)
	}
	notice()
	if a, b := notices(), notices(); a != 1 || b != 0 {
		t.Errorf("announced %d then %d times", a, b)
	}

	exec(`UPDATE sessions SET revoked_at = now()`)
	exec(`UPDATE push_devices SET woken_at = now() - interval '2 minutes'`)
	change("task")
	notice()
	if wakes() != 0 || notices() != 0 {
		t.Error("a signed-out phone was reached")
	}
}
