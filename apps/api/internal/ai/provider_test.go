package ai

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestNewProviderIsOffByDefaultAndRefusesUnknownNames(t *testing.T) {
	for _, name := range []string{"", "disabled", "OFF", " disabled "} {
		p, err := NewProvider(name, func(string) string { return "" })
		if err != nil || p.Name() != "disabled" {
			t.Errorf("%q: %v %v", name, p, err)
		}
	}
	if p, err := NewProvider("echo", nil); err != nil || p.Name() != "echo" {
		t.Errorf("echo: %v %v", p, err)
	}
	_, err := NewProvider("gpt-typo", nil)
	if err == nil || !strings.Contains(err.Error(), "AI_PROVIDER") {
		t.Errorf("an unknown provider must stop the server with a message naming AI_PROVIDER: %v", err)
	}
}

func TestDisabledAndEchoProviders(t *testing.T) {
	if _, err := (Disabled{}).Complete(context.Background(), Completion{}); !errors.Is(err, ErrDisabled) {
		t.Errorf("disabled: %v", err)
	}
	res, err := (Echo{}).Complete(context.Background(), Completion{Messages: []Message{{Role: "user", Text: "<note>a</note><note>b</note>q"}}})
	if err != nil || !strings.Contains(res.Text, "2 note(s)") {
		t.Errorf("echo: %+v %v", res, err)
	}
}

func TestServiceWithTheDisabledProviderSaysSoBeforeTouchingAnything(t *testing.T) {
	s := New(nil, nil, nil, nil, Caps{})
	if s.enabled() {
		t.Fatal("no provider means off")
	}
	if s.caps.Requests != 20 || s.caps.Tokens != 200_000 {
		t.Errorf("default caps: %+v", s.caps)
	}
}

func TestClip(t *testing.T) {
	if got, cut := clip("tiếng việt", 5); got != "tiếng" || !cut {
		t.Errorf("clip: %q %v", got, cut)
	}
	if got, cut := clip("ok", 5); got != "ok" || cut {
		t.Errorf("no clip: %q %v", got, cut)
	}
}
