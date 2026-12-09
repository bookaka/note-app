package httpapi

import (
	"context"
	"testing"

	"note/api/internal/apitest"
	"note/api/internal/push"
)

type fakePush struct {
	saved   []push.Subscription
	removed []string
}

func (f *fakePush) PublicKey() string { return "BPublicKeyForTests" }
func (f *fakePush) Save(_ context.Context, user string, s push.Subscription) error {
	if user != "user-1" || s.Endpoint == "https://bad.example/" {
		return push.ErrInvalid
	}
	f.saved = append(f.saved, s)
	return nil
}
func (f *fakePush) Remove(_ context.Context, _, endpoint string) error {
	f.removed = append(f.removed, endpoint)
	return nil
}

func TestWebPushRoutes(t *testing.T) {
	fake := &fakePush{}
	env := newEnv(t, func(d *Deps) { d.Push = fake })
	c := apitest.New(t, env.engine)
	auth := []string{"Authorization", "Bearer " + env.good}

	r := c.Do("GET", "/v1/push", nil, auth...)
	var info struct {
		PublicKey string `json:"public_key"`
	}
	r.JSON(t, &info)
	if r.Status != 200 || info.PublicKey != "BPublicKeyForTests" {
		t.Fatalf("info: %d %s", r.Status, r.Body)
	}

	body := `{"endpoint":"https://push.example/abc","keys":{"p256dh":"BNc","auth":"xyz"},"time_zone":"Asia/Ho_Chi_Minh"}`
	if r := c.Do("PUT", "/v1/push/subscription", []byte(body), append(auth, "Content-Type", "application/json")...); r.Status != 204 {
		t.Fatalf("subscribe: %d %s", r.Status, r.Body)
	}
	if len(fake.saved) != 1 || fake.saved[0].TimeZone != "Asia/Ho_Chi_Minh" || fake.saved[0].Auth != "xyz" {
		t.Fatalf("saved: %+v", fake.saved)
	}
	bad := `{"endpoint":"https://bad.example/","keys":{"p256dh":"a","auth":"b"}}`
	if r := c.DoUnchecked("PUT", "/v1/push/subscription", []byte(bad), append(auth, "Content-Type", "application/json")...); r.Status != 400 {
		t.Errorf("an invalid subscription answered %d", r.Status)
	}
	if r := c.Do("POST", "/v1/push/unsubscribe", []byte(`{"endpoint":"https://push.example/abc"}`), append(auth, "Content-Type", "application/json")...); r.Status != 204 || len(fake.removed) != 1 {
		t.Errorf("unsubscribe: %d %v", r.Status, fake.removed)
	}
	for _, route := range [][2]string{{"GET", "/v1/push"}, {"PUT", "/v1/push/subscription"}, {"POST", "/v1/push/unsubscribe"}} {
		if r := c.DoUnchecked(route[0], route[1], nil); r.Status != 401 {
			t.Errorf("%s %s without a token: %d", route[0], route[1], r.Status)
		}
	}
}
