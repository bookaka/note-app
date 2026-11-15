package audit

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestEventWritesOneJSONLineWithTheAuditMarker(t *testing.T) {
	var buf bytes.Buffer
	l := New(&buf)
	l.now = func() time.Time { return time.Date(2026, 11, 4, 12, 0, 0, 0, time.UTC) }
	l.Event("account_bootstrapped", map[string]string{"user_id": "u-1", "actor": "cli"})
	line := strings.TrimSpace(buf.String())
	if strings.Count(buf.String(), "\n") != 1 {
		t.Fatalf("want exactly one line, got %q", buf.String())
	}
	var rec map[string]any
	if err := json.Unmarshal([]byte(line), &rec); err != nil {
		t.Fatal(err)
	}
	if rec["event"] != "audit" || rec["audit_event"] != "account_bootstrapped" || rec["user_id"] != "u-1" || rec["time"] != "2026-11-04T12:00:00Z" {
		t.Errorf("record = %v", rec)
	}
}

func TestEventDropsFieldsThatCouldHoldSecretsOrContent(t *testing.T) {
	var buf bytes.Buffer
	New(&buf).Event("x", map[string]string{
		"user_id": "u-1", "password": "pw-secret", "token": "tok-secret", "email": "a@example.test",
		"title": "private title", "note_id": "n-1",
	})
	out := buf.String()
	for _, leaked := range []string{"pw-secret", "tok-secret", "a@example.test", "private title"} {
		if strings.Contains(out, leaked) {
			t.Errorf("audit line leaked %q: %s", leaked, out)
		}
	}
	if !strings.Contains(out, "u-1") || !strings.Contains(out, "n-1") {
		t.Errorf("ids must be kept: %s", out)
	}
}

func TestANilLoggerIsSafe(t *testing.T) {
	var l *Logger
	l.Event("x", nil) // must not panic
}

func TestAllowListedKeysAreStoredInLowerCase(t *testing.T) {
	var buf bytes.Buffer
	New(&buf).Event("x", map[string]string{"User_ID": "u-1", "TIME": "forged", "Event": "forged"})
	var rec map[string]string
	if err := json.Unmarshal(buf.Bytes(), &rec); err != nil {
		t.Fatal(err)
	}
	if rec["user_id"] != "u-1" || rec["User_ID"] != "" {
		t.Errorf("the key should be stored in lower case: %v", rec)
	}
	if rec["time"] == "forged" || rec["event"] != "audit" {
		t.Errorf("a field must never overwrite the fixed ones: %v", rec)
	}
}
