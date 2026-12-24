//go:build integration

package live_test

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"note/api/internal/bodysync"
	"note/api/internal/live"
	"note/api/internal/yjs/yjstest"
)

// The P1 regression: a bad or oversized message closes only that socket; the server and every
// other socket keep working.
func TestABadOrOversizedFrameClosesOnlyThatSocket(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	e.note(e.alice, noteA)
	tok := e.token(e.alice)
	bystander := e.authed(tok)
	bystander.open(noteA, nil)

	cases := map[string]func(c *client){
		"over 6 MiB": func(c *client) { c.sendRaw([]byte(`{"t":"ping","pad":"` + strings.Repeat("x", 6<<20) + `"}`)) },
		"not JSON":   func(c *client) { c.sendRaw([]byte("{{{")) },
		"unknown":    func(c *client) { c.send(map[string]any{"t": "explode"}) },
		"bad note":   func(c *client) { c.send(map[string]any{"t": "open", "note": "../../etc"}) },
		"bad base64": func(c *client) { c.send(map[string]any{"t": "update", "note": noteA, "data": "%%%"}) },
		"binary": func(c *client) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = c.ws.Write(ctx, websocket.MessageBinary, []byte{1, 2, 3})
		},
	}
	for name, send := range cases {
		c := e.authed(tok)
		c.ping()
		send(c)
		if code := c.closed(5 * time.Second); code != live.CodeInvalidFrame {
			t.Errorf("%s: close %d, want 4005", name, code)
		}
		bystander.ping()
	}
	// The server still accepts sockets and stores updates.
	fresh := e.authed(tok)
	fresh.open(noteA, nil)
	fresh.update(noteA, yjstest.Updates(t, "formatted-sample")[0], "after")
	if f := fresh.next(); f.T != "ack" {
		t.Fatalf("after the bad frames: %s", f.raw)
	}
	if f := bystander.next(); f.T != "update" {
		t.Fatalf("the bystander missed the relay: %s", f.raw)
	}
}

func TestAnUpdateOverTheLimitInsideAFrameIsRejectedAndTheSocketStays(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	e.note(e.alice, noteA)
	c := e.authed(e.token(e.alice))
	c.open(noteA, nil)
	big := make([]byte, bodysync.MaxUpdateBytes+1) // 4 MiB + 1 decoded, about 5.6 MB of base64: under 6 MiB
	c.update(noteA, big, "big")
	if f := c.next(); f.T != "rejected" || f.Reason != "too_large" || f.Ref != "big" {
		t.Fatalf("got %s", f.raw)
	}
	c.ping()
}

func TestMoreThan50FramesASecondCloseTheSocketWith4006(t *testing.T) {
	e := newEnv(t, live.Config{}, 0)
	tok := e.token(e.alice)
	other := e.authed(tok)
	other.ping()

	// 40 frames at once are fine (the burst is 50).
	c := e.authed(tok)
	for i := 0; i < 40; i++ {
		c.send(map[string]any{"t": "ping"})
	}
	for i := 0; i < 40; i++ {
		if f := c.next(); f.T != "pong" {
			t.Fatalf("pong %d: %s", i, f.raw)
		}
	}
	// 80 at once are not.
	flood := e.authed(tok)
	flood.ping()
	payload := []byte(`{"t":"ping"}`)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for i := 0; i < 80; i++ {
		if err := flood.ws.Write(ctx, websocket.MessageText, payload); err != nil {
			break // closed by the server mid-flood
		}
	}
	if code := flood.closed(5 * time.Second); code != live.CodeLimit {
		t.Errorf("flood: close %d, want 4006", code)
	}
	other.ping()
}

// waitForSockets waits until the server counts n open sockets.
func (e *env) waitForSockets(n int) {
	e.t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for e.hub.Count() != n {
		if time.Now().After(deadline) {
			e.t.Fatalf("%d sockets open, want %d", e.hub.Count(), n)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestSocketLimitsInTotalAndBeforeAuth(t *testing.T) {
	e := newEnv(t, live.Config{MaxSockets: 6, AuthTimeout: 10 * time.Second}, 0)
	tok := e.token(e.alice)

	// Three sockets from one address that have not signed in: the fourth is closed with 4006.
	var waiting []*client
	for i := 0; i < 3; i++ {
		waiting = append(waiting, e.dial(""))
	}
	// A dial returns before the server has counted the socket: on a slow machine the fourth could be
	// counted before the third, which would then be the one that is closed.
	e.waitForSockets(3)
	if code := e.dial("").closed(5 * time.Second); code != live.CodeLimit {
		t.Errorf("fourth unauthenticated socket: close %d, want 4006", code)
	}
	// Once one of them signs in, another may wait for auth.
	waiting[0].send(map[string]any{"t": "auth", "token": tok})
	waiting[0].ping()
	late := e.dial("")
	late.send(map[string]any{"t": "auth", "token": tok})
	late.ping()

	// Total: 6 sockets are open (2 signed in, 2 waiting, plus 2 more signed in); the seventh is refused.
	// One at a time: a socket counts as unauthenticated until its auth frame is processed.
	a := e.authed(tok)
	a.ping()
	b := e.authed(tok)
	b.ping()
	if n := e.hub.Count(); n != 6 {
		t.Fatalf("%d sockets open, want 6", n)
	}
	// The limit is applied when the socket connects: it is closed before it could sign in, so the
	// test only waits for the close (writing an auth frame could race with it on a slow machine).
	if code := e.dial("").closed(5 * time.Second); code != live.CodeLimit {
		t.Errorf("seventh socket: close %d, want 4006", code)
	}
	// Closing one frees a place.
	_ = a.ws.Close(websocket.StatusNormalClosure, "")
	e.waitForSockets(5)
	again := e.authed(tok)
	again.ping()
}

// A client that stops reading fills its own bounded queue and is closed; the writer and the other
// sockets are not slowed down.
func TestASlowReaderIsClosedWithoutHoldingUpTheOthers(t *testing.T) {
	e := newEnv(t, live.Config{SendQueueFrames: 8, SendQueueBytes: 1 << 20, FramesPerSecond: 1000}, 0)
	e.note(e.alice, noteA)
	tok := e.token(e.alice)

	// The slow socket signs in and opens the note, then never reads again.
	url := "ws" + strings.TrimPrefix(e.srv.URL, "http") + "/v1/live"
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	slow, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer slow.CloseNow()
	_ = slow.Write(ctx, websocket.MessageText, []byte(`{"t":"auth","token":"`+tok+`"}`))
	_ = slow.Write(ctx, websocket.MessageText, []byte(`{"t":"open","note":"`+noteA+`"}`))

	fast := e.authed(tok)
	fast.open(noteA, nil)
	writer := e.authed(tok)
	writer.open(noteA, nil)
	time.Sleep(200 * time.Millisecond) // let the slow socket's open land
	before := e.hub.Count()

	big := yjstest.Updates(t, "large-note")[0] // about 200 KB; repeated updates are valid
	frame := []byte(`{"t":"update","note":"` + noteA + `","data":"` + base64.StdEncoding.EncodeToString(big) + `","ref":"x"}`)
	slowClosed := false
	for i := 0; i < 120 && !slowClosed; i++ {
		start := time.Now()
		writer.sendRaw(frame)
		if f := writer.next(); f.T != "ack" {
			t.Fatalf("write %d: %s", i, f.raw)
		}
		if d := time.Since(start); d > 3*time.Second {
			t.Fatalf("write %d took %v: the slow socket held the writer up", i, d)
		}
		if f := fast.next(); f.T != "update" {
			t.Fatalf("the fast socket missed relay %d: %s", i, f.raw)
		}
		slowClosed = e.hub.Count() == before-1
	}
	if !slowClosed {
		t.Fatalf("the slow socket was never closed (%d sockets)", e.hub.Count())
	}
	fast.ping()
	writer.ping()
}
