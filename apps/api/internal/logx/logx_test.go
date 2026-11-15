package logx

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"testing"
)

func capture(t *testing.T, fn func(l *slog.Logger)) string {
	t.Helper()
	var buf bytes.Buffer
	fn(New(&buf, slog.LevelDebug))
	return buf.String()
}

func TestSensitiveKeysAreRedacted(t *testing.T) {
	out := capture(t, func(l *slog.Logger) {
		l.Info("request",
			"password", "pw-secret-1",
			"token", "tok-secret-2",
			"authorization", "Bearer tok-secret-3",
			"code", "oauth-code-4",
			"query", "code=oauth-code-5&state=abc",
			"title", "My private note title",
			"content", "note body text",
			"cookie", "session=cookie-secret-6",
			slog.Group("req", slog.String("Password", "pw-secret-7"), slog.String("method", "GET")),
		)
	})
	for _, leaked := range []string{
		"pw-secret-1", "tok-secret-2", "tok-secret-3", "oauth-code-4", "oauth-code-5",
		"private note title", "note body text", "cookie-secret-6", "pw-secret-7",
	} {
		if strings.Contains(out, leaked) {
			t.Errorf("log leaked %q:\n%s", leaked, out)
		}
	}
	if !strings.Contains(out, "GET") {
		t.Errorf("harmless attributes must survive:\n%s", out)
	}
}

func TestSecretValuesAreRedactedWhateverTheKey(t *testing.T) {
	out := capture(t, func(l *slog.Logger) {
		l.Info("startup", "value", Secret("do-not-print"))
	})
	if strings.Contains(out, "do-not-print") {
		t.Errorf("Secret leaked:\n%s", out)
	}
}

func TestLevelIsHonoured(t *testing.T) {
	var buf bytes.Buffer
	l := New(&buf, slog.LevelWarn)
	l.Info("hidden")
	l.Warn("shown")
	if strings.Contains(buf.String(), "hidden") || !strings.Contains(buf.String(), "shown") {
		t.Errorf("unexpected output: %s", buf.String())
	}
}

func TestDeniedGroupNamesRedactTheirChildren(t *testing.T) {
	out := capture(t, func(l *slog.Logger) {
		l.Info("request", slog.Group("token", slog.String("value", "group-secret-1")))
		l.WithGroup("password").Info("request", "v", "group-secret-2")
		l.With(slog.Group("headers", slog.String("X-Api-Key", "group-secret-3"))).Info("request")
	})
	for _, leaked := range []string{"group-secret-1", "group-secret-2", "group-secret-3"} {
		if strings.Contains(out, leaked) {
			t.Errorf("log leaked %q:\n%s", leaked, out)
		}
	}
}

func TestMoreSecretBearingKeysAreRedacted(t *testing.T) {
	out := capture(t, func(l *slog.Logger) {
		l.Info("request",
			"api-key", "key-secret-1", "x-api-key", "key-secret-2", "session_id", "key-secret-3",
			"bearer", "key-secret-4", "credential", "key-secret-5", "jwt", "key-secret-6",
			"passphrase", "key-secret-7", "id_token", "key-secret-8",
		)
	})
	for i := 1; i <= 8; i++ {
		if strings.Contains(out, "key-secret-"+string(rune('0'+i))) {
			t.Errorf("log leaked key-secret-%d:\n%s", i, out)
		}
	}
}

func TestSecretDoesNotLeakThroughFmtOrJSON(t *testing.T) {
	s := Secret("fmt-secret-value")
	text := fmt.Sprintf("%v %+v %s %#v", s, s, s, s)
	if strings.Contains(text, "fmt-secret-value") {
		t.Errorf("fmt leaked: %s", text)
	}
	raw, err := json.Marshal(map[string]any{"k": s})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "fmt-secret-value") {
		t.Errorf("json leaked: %s", raw)
	}
}
