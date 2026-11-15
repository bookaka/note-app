package live

import (
	"strings"
	"testing"
	"time"
)

func TestDefaultsAreTheProtocolLimits(t *testing.T) {
	c := Config{}.withDefaults()
	if c.AuthTimeout != 5*time.Second || c.MaxFrameBytes != 6<<20 || c.FramesPerSecond != 50 ||
		c.MaxSockets != 100 || c.MaxUnauthPerAddr != 3 || c.SendQueueFrames != 256 ||
		c.SendQueueBytes != 8<<20 || c.SessionCache != time.Second {
		t.Fatalf("defaults differ from api/live-protocol.md: %+v", c)
	}
}

func TestBucketAllowsTheRateAndRefillsOverTime(t *testing.T) {
	start := time.Date(2026, 11, 14, 12, 0, 0, 0, time.UTC)
	b := newBucket(50, start)
	for i := 0; i < 50; i++ {
		if !b.take(start) {
			t.Fatalf("frame %d of a burst of 50 refused", i+1)
		}
	}
	if b.take(start) {
		t.Fatal("frame 51 in the same instant allowed")
	}
	if !b.take(start.Add(20 * time.Millisecond)) { // one token per 20 ms
		t.Fatal("a token did not come back after 20 ms")
	}
	if b.take(start.Add(20 * time.Millisecond)) {
		t.Fatal("two tokens after 20 ms")
	}
	// A steady 50 per second is fine forever; the bucket never holds more than one second's worth.
	now := start.Add(10 * time.Second)
	for i := 0; i < 50; i++ {
		if !b.take(now) {
			t.Fatalf("after a pause, frame %d refused", i+1)
		}
	}
	if b.take(now) {
		t.Fatal("the bucket saved up more than one second of tokens")
	}
	for i := 1; i <= 500; i++ {
		if !b.take(now.Add(time.Duration(i) * 20 * time.Millisecond)) {
			t.Fatalf("steady 50/s refused at frame %d", i)
		}
	}
}

func TestParseFrameRefusesBadShapes(t *testing.T) {
	note := "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	bad := []string{
		``, `null`, `[]`, `"auth"`, `{}`, `{"t":"nope"}`, `{"t":"auth"}`,
		`{"t":"auth","token":"` + strings.Repeat("x", 1025) + `"}`, // over the cap for an access token (JWT)
		`{"t":"open"}`, `{"t":"open","note":"not-a-uuid"}`,
		`{"t":"open","note":"` + note + `","sv":"***"}`,
		`{"t":"update","note":"` + note + `"}`,
		`{"t":"update","note":"` + note + `","data":"***"}`,
		`{"t":"update","note":"` + note + `","data":"AA==","ref":"` + strings.Repeat("r", 257) + `"}`,
		`{"t":"close_note","note":"x"}`,
		`{"t":1}`,
	}
	for _, raw := range bad {
		if _, err := parseFrame([]byte(raw)); err == nil {
			t.Errorf("accepted %q", raw)
		}
	}
	good := []string{
		`{"t":"auth","token":"ns_x","client_version":"1.0.0"}`,
		`{"t":"auth","token":"` + strings.Repeat("x", 1024) + `"}`,
		`{"t":"open","note":"` + strings.ToUpper(note) + `"}`,
		`{"t":"update","note":"` + note + `","data":"AA==","ref":"r","extra":true}`,
		`{"t":"close_note","note":"` + note + `"}`,
		`{"t":"ping"}`,
	}
	for _, raw := range good {
		if _, err := parseFrame([]byte(raw)); err != nil {
			t.Errorf("refused %q", raw)
		}
	}
}
