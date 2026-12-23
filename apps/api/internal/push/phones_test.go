package push

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
)

type fakePhones struct {
	wakes     []Phone
	notices   []PhoneNotice
	saved     []Phone
	forgotten []string
	unclaimed []string
}

func (f *fakePhones) SavePhone(_ context.Context, _, _ string, p Phone) error {
	f.saved = append(f.saved, p)
	return nil
}
func (f *fakePhones) RemovePhone(context.Context, string, string) error { return nil }
func (f *fakePhones) Forget(_ context.Context, t []string) error {
	f.forgotten = append(f.forgotten, t...)
	return nil
}
func (f *fakePhones) ClaimWakes(context.Context, time.Duration) ([]Phone, error) {
	w := f.wakes
	f.wakes = nil
	return w, nil
}
func (f *fakePhones) Unclaim(_ context.Context, t []string) error {
	f.unclaimed = append(f.unclaimed, t...)
	return nil
}
func (f *fakePhones) ClaimNotices(context.Context) ([]PhoneNotice, error) {
	n := f.notices
	f.notices = nil
	return n, nil
}

type fakeExpo struct {
	sent     [][]PhoneMessage
	answer   func(m PhoneMessage) Outcome
	err      error
	receipts map[string]Outcome
}

func (f *fakeExpo) Send(_ context.Context, m []PhoneMessage) ([]Outcome, error) {
	if f.err != nil {
		return nil, f.err
	}
	f.sent = append(f.sent, m)
	out := make([]Outcome, len(m))
	for i, x := range m {
		out[i] = Outcome{Ticket: "t-" + x.To}
		if f.answer != nil {
			out[i] = f.answer(x)
		}
	}
	return out, nil
}
func (f *fakeExpo) Receipts(context.Context, []string) (map[string]Outcome, error) {
	return f.receipts, nil
}

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

func TestAWakeIsSilentAndANoticeSaysNothingPrivate(t *testing.T) {
	store := &fakePhones{
		wakes:   []Phone{{Token: "a", Platform: "android"}, {Token: "i", Platform: "ios"}},
		notices: []PhoneNotice{{Phone: Phone{Token: "a", Language: "vi"}, Kind: "mentioned"}, {Phone: Phone{Token: "a"}, Kind: "something_new"}},
	}
	expo := &fakeExpo{}
	if n, err := NewPhones(store, expo, quiet).Tick(context.Background()); err != nil || n != 3 {
		t.Fatalf("tick: %d %v", n, err)
	}
	notice, wake := expo.sent[0], expo.sent[1]
	if len(notice) != 1 || notice[0].Title != "Có người nhắc đến bạn" || notice[0].Data["kind"] != "notice" {
		t.Errorf("notice: %+v", notice)
	}
	if len(wake) != 2 || wake[0].Title+wake[0].Body+wake[0].Sound != "" || !wake[0].ContentAvailable || wake[0].Priority != "high" || wake[1].Priority != "normal" {
		t.Errorf("wake: %+v", wake)
	}
}

func TestPhonesThatAreGoneAreForgottenAndAFailedWakeIsTriedAgain(t *testing.T) {
	store := &fakePhones{wakes: []Phone{{Token: "gone"}, {Token: "here"}, {Token: "later"}}}
	expo := &fakeExpo{answer: func(m PhoneMessage) Outcome {
		if m.To == "gone" {
			return Outcome{Gone: true}
		}
		return Outcome{Ticket: m.To}
	}, receipts: map[string]Outcome{"later": {Gone: true}, "here": {}}}
	s := NewPhones(store, expo, quiet)
	ctx := context.Background()
	if n, err := s.Tick(ctx); err != nil || n != 2 || !slices.Equal(store.forgotten, []string{"gone"}) {
		t.Fatalf("tick: %d %v %v", n, err, store.forgotten)
	}
	if err := s.CheckReceipts(ctx, time.Now()); err != nil || len(store.forgotten) != 1 {
		t.Errorf("receipts were asked for too early: %v", store.forgotten)
	}
	if err := s.CheckReceipts(ctx, time.Now().Add(time.Hour)); err != nil || !slices.Equal(store.forgotten, []string{"gone", "later"}) {
		t.Errorf("after the receipts: %v %v", store.forgotten, err)
	}
	store.wakes, expo.err = []Phone{{Token: "x"}}, errors.New("down")
	if _, err := s.Tick(ctx); err == nil || !slices.Equal(store.unclaimed, []string{"x"}) {
		t.Errorf("a wake was lost: %v %v", store.unclaimed, err)
	}
}

func TestManyPhonesGoInBatches(t *testing.T) {
	store := &fakePhones{wakes: make([]Phone, 250)}
	expo := &fakeExpo{}
	if n, err := NewPhones(store, expo, quiet).Tick(context.Background()); err != nil || n != 250 || len(expo.sent) != 3 {
		t.Errorf("%d in %d batches: %v", n, len(expo.sent), err)
	}
}

func TestOnlyExpoTokensAreSaved(t *testing.T) {
	store := &fakePhones{}
	s := NewPhones(store, nil, quiet)
	for _, p := range []Phone{{Token: "abc", Platform: "ios"}, {Token: "ExponentPushToken[abcdefghijklmnop]", Platform: "web"}, {Token: "ExponentPushToken[abcdef ghijklmnop]", Platform: "ios"}} {
		if err := s.Save(context.Background(), "u", "s", p); !errors.Is(err, ErrInvalid) {
			t.Errorf("%+v: %v", p, err)
		}
	}
	if err := s.Save(context.Background(), "u", "s", Phone{Token: "ExponentPushToken[abcdefghijklmnop]", Platform: "ios", Language: "fr"}); err != nil || store.saved[0].Language != "en" {
		t.Errorf("saved: %+v %v", store.saved, err)
	}
}

func TestExpoSpeaksItsProtocol(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if r.Header.Get("Authorization") != "Bearer secret" {
			w.WriteHeader(401)
			return
		}
		switch r.URL.Path {
		case "/--/api/v2/push/send":
			var in []map[string]any
			if json.Unmarshal(raw, &in) != nil || in[0]["to"] != "a" || strings.Contains(string(raw), "title") {
				t.Errorf("sent %s", raw)
			}
			_, _ = io.WriteString(w, `{"data":[{"status":"ok","id":"1"},{"status":"error","message":"x","details":{"error":"DeviceNotRegistered"}}]}`)
		case "/--/api/v2/push/getReceipts":
			if string(raw) != `{"ids":["1"]}` {
				t.Errorf("asked %s", raw)
			}
			_, _ = io.WriteString(w, `{"data":{"1":{"status":"error","details":{"error":"MessageRateExceeded"}}}}`)
		}
	}))
	defer srv.Close()
	e := Expo{BaseURL: srv.URL, AccessToken: "secret"}
	out, err := e.Send(context.Background(), []PhoneMessage{{To: "a", ContentAvailable: true}, {To: "b"}})
	if err != nil || len(out) != 2 || out[0].Ticket != "1" || !out[1].Gone {
		t.Errorf("send: %+v %v", out, err)
	}
	rec, err := e.Receipts(context.Background(), []string{"1"})
	if err != nil || rec["1"].Err != "MessageRateExceeded" || rec["1"].Gone {
		t.Errorf("receipts: %+v %v", rec, err)
	}
	if _, err := (Expo{BaseURL: srv.URL}).Send(context.Background(), []PhoneMessage{{To: "a"}}); err == nil || strings.Contains(err.Error(), "secret") {
		t.Errorf("refused: %v", err)
	}
}
