//go:build integration

package push

import (
	"context"
	"io"
	"log/slog"
	"testing"
	"time"

	"note/api/internal/testdb"
)

func TestPGStoreAndTick(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	var user string
	if err := pool.QueryRow(ctx, `INSERT INTO users (email) VALUES ('alice@example.test') RETURNING id::text`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	const task = "0b6c2c34-6a56-4d52-9d3e-0f1c0a1b2c3d"
	if _, err := pool.Exec(ctx,
		`INSERT INTO user_items (user_id, kind, id, data, deleted, seq) VALUES ($1::uuid, 'task', $2::uuid, $3::jsonb, false, nextval('user_items_seq'))`,
		user, task, dueTask); err != nil {
		t.Fatal(err)
	}
	store := NewPGStore(pool)
	sender := &fakeSender{}
	svc := New(store, sender, "pub", slog.New(slog.NewTextHandler(io.Discard, nil)))
	sub := Subscription{Endpoint: "https://push.example/a", P256dh: "BNc", Auth: "abc", TimeZone: "UTC"}
	if err := svc.Save(ctx, user, sub); err != nil {
		t.Fatal(err)
	}
	if err := svc.Save(ctx, user, sub); err != nil { // the same address again replaces it
		t.Fatal(err)
	}
	now := time.Date(2026, 11, 26, 8, 46, 0, 0, time.UTC)
	if n, err := svc.Tick(ctx, now); err != nil || n != 1 {
		t.Fatalf("tick: %d %v", n, err)
	}
	if n, _ := svc.Tick(ctx, now.Add(30*time.Second)); n != 0 {
		t.Errorf("sent twice: %d", n)
	}
	// a deleted task is not reminded
	if _, err := pool.Exec(ctx, `UPDATE user_items SET deleted = true, data = NULL WHERE id = $1::uuid`, task); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM push_sent`); err != nil {
		t.Fatal(err)
	}
	if n, _ := svc.Tick(ctx, now); n != 0 {
		t.Errorf("a deleted task was sent: %d", n)
	}
	// a browser the push service forgot is dropped
	if _, err := pool.Exec(ctx, `UPDATE user_items SET deleted = false, data = $2::jsonb WHERE id = $1::uuid`, task, dueTask); err != nil {
		t.Fatal(err)
	}
	sender.status = map[string]int{sub.Endpoint: 410}
	if _, err := svc.Tick(ctx, now); err != nil {
		t.Fatal(err)
	}
	subs, _ := store.Subscriptions(ctx)
	if len(subs) != 0 {
		t.Errorf("the gone browser stayed: %d", len(subs))
	}
	// a person who is removed takes their subscriptions with them
	_ = svc.Save(ctx, user, sub)
	if _, err := pool.Exec(ctx, `DELETE FROM users WHERE id = $1::uuid`, user); err != nil {
		t.Fatal(err)
	}
	if subs, _ := store.Subscriptions(ctx); len(subs) != 0 {
		t.Errorf("subscriptions outlived the account: %d", len(subs))
	}
}
