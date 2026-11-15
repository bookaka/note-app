package admin

import (
	"bytes"
	"strings"
	"testing"
)

func TestReadPasswordFromStdinKeepsSpacesAndStripsTheNewline(t *testing.T) {
	got, err := ReadPassword(strings.NewReader("  a pass phrase with spaces  \r\nnext line ignored\n"), &bytes.Buffer{})
	if err != nil || got != "  a pass phrase with spaces  " {
		t.Errorf("got %q %v", got, err)
	}
	if _, err := ReadPassword(strings.NewReader("\n"), &bytes.Buffer{}); err == nil {
		t.Error("an empty line must be refused")
	}
	if _, err := ReadPassword(strings.NewReader(""), &bytes.Buffer{}); err == nil {
		t.Error("no input must be refused")
	}
}

func TestParseArgsHasNoPasswordFlag(t *testing.T) {
	if _, err := ParseBootstrapArgs([]string{"--email", "a@example.test", "--password", "x"}); err == nil {
		t.Error("there must be no --password flag: passwords never travel in arguments")
	}
	a, err := ParseBootstrapArgs([]string{"--email", "a@example.test"})
	if err != nil || a.Email != "a@example.test" {
		t.Errorf("%v %v", a, err)
	}
	if _, err := ParseBootstrapArgs(nil); err == nil {
		t.Error("--email is required")
	}
	if _, err := ParseResetArgs([]string{"--email", "a@example.test", "--password", "x"}); err == nil {
		t.Error("no --password flag on reset-password either")
	}
	r, err := ParseResetArgs([]string{"--email", "a@example.test"})
	if err != nil || r != "a@example.test" {
		t.Errorf("%q %v", r, err)
	}
}

// Usernames are no longer a way to name an account: sign-in and the operator commands take an
// email only.
func TestCommandsTakeAnEmailOnly(t *testing.T) {
	for name, args := range map[string][]string{
		"reset --identifier":  {"--identifier", "a@example.test"},
		"reset without email": {},
		"reset positional":    {"a@example.test"},
	} {
		if _, err := ParseResetArgs(args); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := ParseBootstrapArgs([]string{"--email", "a@example.test", "--username", "boss"}); err == nil {
		t.Error("bootstrap --username: accepted")
	}
	_, err := ParseResetArgs([]string{"--identifier", "boss"})
	if err == nil || !strings.Contains(err.Error(), "--email") {
		t.Errorf("the usage must name --email: %v", err)
	}
}

func TestReadPasswordCapsALongLine(t *testing.T) {
	huge := strings.Repeat("a", 5000) + "\n"
	if _, err := ReadPassword(strings.NewReader(huge), &bytes.Buffer{}); err == nil {
		t.Error("a line longer than 1024 bytes must be refused, not read into memory")
	}
}
