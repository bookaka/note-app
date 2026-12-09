package push

import (
	"context"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"
)

type fakeStore struct {
	subs    []UserSubscription
	tasks   map[string][]TaskRow
	claimed map[string]bool
	removed []string
}

func (f *fakeStore) Save(context.Context, string, Subscription) error { return nil }
func (f *fakeStore) Remove(_ context.Context, _, endpoint string) error {
	f.removed = append(f.removed, endpoint)
	return nil
}
func (f *fakeStore) Subscriptions(context.Context) ([]UserSubscription, error) { return f.subs, nil }
func (f *fakeStore) Tasks(_ context.Context, user string) ([]TaskRow, error) {
	return f.tasks[user], nil
}
func (f *fakeStore) Claim(_ context.Context, user, key string) (bool, error) {
	k := user + "/" + key
	if f.claimed[k] {
		return false, nil
	}
	f.claimed[k] = true
	return true, nil
}
func (f *fakeStore) Prune(context.Context, time.Time) error { return nil }

type fakeSender struct {
	status map[string]int
	sent   []string
}

func (s *fakeSender) Send(_ context.Context, sub Subscription, payload []byte) (int, error) {
	s.sent = append(s.sent, sub.Endpoint+" "+string(payload))
	if st, ok := s.status[sub.Endpoint]; ok {
		return st, nil
	}
	return 201, nil
}

func service(store *fakeStore, sender *fakeSender) *Service {
	return New(store, sender, "pub", slog.New(slog.NewTextHandler(io.Discard, nil)))
}

const dueTask = `{"title":"Họp nhóm","day":"2026-11-26","start":540,"end":null,"remind":15,"repeat":"none","done_day":null,"parent":null}`

func TestTickSendsOnceToEveryBrowser(t *testing.T) {
	store := &fakeStore{
		subs: []UserSubscription{
			{UserID: "u1", Subscription: Subscription{Endpoint: "https://push.example/a", TimeZone: "UTC"}},
			{UserID: "u1", Subscription: Subscription{Endpoint: "https://push.example/b", TimeZone: "UTC"}},
			{UserID: "u2", Subscription: Subscription{Endpoint: "https://push.example/c", TimeZone: "UTC"}},
		},
		tasks:   map[string][]TaskRow{"u1": {{ID: "t1", Data: []byte(dueTask)}}},
		claimed: map[string]bool{},
	}
	sender := &fakeSender{}
	svc := service(store, sender)
	now := time.Date(2026, 11, 26, 8, 46, 0, 0, time.UTC)
	n, err := svc.Tick(context.Background(), now)
	if err != nil || n != 2 {
		t.Fatalf("first tick: %d, %v", n, err)
	}
	if !strings.Contains(sender.sent[0], `"title":"Họp nhóm"`) || !strings.Contains(sender.sent[0], `"body":"09:00"`) {
		t.Errorf("payload: %s", sender.sent[0])
	}
	// the next tick, seconds later, sends nothing again
	if n, _ := svc.Tick(context.Background(), now.Add(30*time.Second)); n != 0 {
		t.Errorf("sent again: %d", n)
	}
	// not due yet at 08:30
	store.claimed = map[string]bool{}
	if n, _ := svc.Tick(context.Background(), now.Add(-16*time.Minute)); n != 0 {
		t.Errorf("sent early: %d", n)
	}
}

func TestTickForgetsABrowserThatIsGone(t *testing.T) {
	store := &fakeStore{
		subs:    []UserSubscription{{UserID: "u1", Subscription: Subscription{Endpoint: "https://push.example/gone", TimeZone: "UTC"}}},
		tasks:   map[string][]TaskRow{"u1": {{ID: "t1", Data: []byte(dueTask)}}},
		claimed: map[string]bool{},
	}
	sender := &fakeSender{status: map[string]int{"https://push.example/gone": 410}}
	n, _ := service(store, sender).Tick(context.Background(), time.Date(2026, 11, 26, 8, 46, 0, 0, time.UTC))
	if n != 0 || len(store.removed) != 1 {
		t.Errorf("sent %d, removed %v", n, store.removed)
	}
}

func TestSaveValidates(t *testing.T) {
	svc := service(&fakeStore{}, &fakeSender{})
	good := Subscription{Endpoint: "https://push.example/x", P256dh: "BNc", Auth: "abc", TimeZone: "Asia/Ho_Chi_Minh"}
	if err := svc.Save(context.Background(), "u", good); err != nil {
		t.Fatalf("good: %v", err)
	}
	for name, mod := range map[string]func(Subscription) Subscription{
		"http endpoint": func(s Subscription) Subscription { s.Endpoint = "http://x"; return s },
		"no keys":       func(s Subscription) Subscription { s.Auth = ""; return s },
		"bad zone":      func(s Subscription) Subscription { s.TimeZone = "Mars/Base"; return s },
	} {
		if err := svc.Save(context.Background(), "u", mod(good)); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}
