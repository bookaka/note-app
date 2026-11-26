package links

import (
	"context"
	"errors"
	"strings"
	"testing"
)

type memStore struct{ byNote map[string]Link }

func (m *memStore) Get(_ context.Context, id string) (Link, bool, error) {
	l, ok := m.byNote[id]
	return l, ok, nil
}
func (m *memStore) Create(_ context.Context, id, _ string, token string) (Link, error) {
	if l, ok := m.byNote[id]; ok {
		return l, nil
	}
	m.byNote[id] = Link{Token: token}
	return m.byNote[id], nil
}
func (m *memStore) Delete(_ context.Context, id string) error { delete(m.byNote, id); return nil }
func (m *memStore) Find(context.Context, string) (string, string, bool, error) {
	return "", "", false, nil
}

func TestACreatedLinkIsTheSameUntilItIsTurnedOffAndThenNew(t *testing.T) {
	s := New(&memStore{byNote: map[string]Link{}}, nil, nil)
	ctx := context.Background()
	if _, err := s.Get(ctx, "n"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("no link yet: %v", err)
	}
	a, _ := s.Create(ctx, "u", "n")
	b, _ := s.Create(ctx, "u", "n")
	if a.Token == "" || a.Token != b.Token {
		t.Fatalf("the same link twice: %q %q", a.Token, b.Token)
	}
	if err := s.Delete(ctx, "n"); err != nil {
		t.Fatal(err)
	}
	c, _ := s.Create(ctx, "u", "n")
	if c.Token == a.Token {
		t.Fatal("a new link after it was turned off must be a new address")
	}
}

func TestTokensAreLongRandomAndURLSafe(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 50; i++ {
		tok := newToken()
		if len(tok) != 43 || strings.ContainsAny(tok, "+/=") || seen[tok] {
			t.Fatalf("bad token %q", tok)
		}
		seen[tok] = true
	}
}

func TestAnImplausibleTokenIsNotLookedUp(t *testing.T) {
	s := New(&memStore{byNote: map[string]Link{}}, nil, nil)
	for _, tok := range []string{"", "short", strings.Repeat("a", 65)} {
		if _, err := s.Open(context.Background(), tok); !errors.Is(err, ErrNotFound) {
			t.Fatalf("%q: %v", tok, err)
		}
	}
}
