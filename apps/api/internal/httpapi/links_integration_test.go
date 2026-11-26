//go:build integration

package httpapi_test

import (
	"strings"
	"testing"

	"note/api/internal/yjs/yjstest"
)

type linkOut struct {
	Token     string `json:"token"`
	CreatedAt string `json:"created_at"`
}

type publicOut struct {
	Title    string `json:"title"`
	Markdown string `json:"markdown"`
}

func TestANoteIsReadableThroughItsLinkUntilItIsTurnedOff(t *testing.T) {
	s := newSharesEnv(t)
	s.create(t, s.alice, noteA)
	if st, _, code := s.push(t, s.alice, noteA, yjstest.Updates(t, "formatted-sample")[0], "k1"); st != 200 {
		t.Fatalf("push: %d %s", st, code)
	}

	// no link yet
	if r := s.client.Do("GET", "/v1/notes/"+noteA+"/link", nil, s.alice...); r.Status != 404 {
		t.Fatalf("a note has no link until one is made: %d %s", r.Status, r.Body)
	}
	var link linkOut
	r := s.client.Do("POST", "/v1/notes/"+noteA+"/link", nil, s.alice...)
	r.JSON(t, &link)
	if r.Status != 200 || len(link.Token) != 43 {
		t.Fatalf("make the link: %d %s", r.Status, r.Body)
	}
	// asking again is the same link
	var again linkOut
	s.client.Do("POST", "/v1/notes/"+noteA+"/link", nil, s.alice...).JSON(t, &again)
	if again.Token != link.Token {
		t.Fatalf("the same link while it is on: %q vs %q", again.Token, link.Token)
	}

	// anyone, with no sign-in, reads the title and the text
	pub := s.client.Do("GET", "/v1/public/notes/"+link.Token, nil)
	var got publicOut
	pub.JSON(t, &got)
	if pub.Status != 200 || got.Title != "first" || strings.TrimSpace(got.Markdown) == "" {
		t.Fatalf("open the link: %d %s", pub.Status, pub.Body)
	}
	if cc := pub.Header.Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("a link answer must not be cached: %q", cc)
	}
	if robots := pub.Header.Get("X-Robots-Tag"); !strings.Contains(robots, "noindex") {
		t.Fatalf("a link answer must not be indexed: %q", robots)
	}

	// turn it off: the address stops working, and a new one is a new address
	if r := s.client.Do("DELETE", "/v1/notes/"+noteA+"/link", nil, s.alice...); r.Status != 204 {
		t.Fatalf("turn it off: %d %s", r.Status, r.Body)
	}
	if r := s.client.Do("GET", "/v1/public/notes/"+link.Token, nil); r.Status != 404 {
		t.Fatalf("a turned-off link answers 404: %d", r.Status)
	}
	var next linkOut
	s.client.Do("POST", "/v1/notes/"+noteA+"/link", nil, s.alice...).JSON(t, &next)
	if next.Token == link.Token {
		t.Fatal("a new link must be a new address")
	}
}

func TestOnlyTheOwnerMakesALinkAndADeletedNoteHasNone(t *testing.T) {
	s := newSharesEnv(t)
	s.create(t, s.alice, noteA)
	if st, _ := s.share(t, s.alice, noteA, s.bobID, s.team); st >= 300 {
		t.Fatalf("share: %d", st)
	}
	// someone the note is shared with, and a stranger, cannot make or read its link
	for _, who := range [][]string{s.bob, s.carol} {
		if r := s.client.Do("POST", "/v1/notes/"+noteA+"/link", nil, who...); r.Status != 403 && r.Status != 404 {
			t.Fatalf("a non-owner must not make a link: %d", r.Status)
		}
		if r := s.client.Do("GET", "/v1/notes/"+noteA+"/link", nil, who...); r.Status != 403 && r.Status != 404 {
			t.Fatalf("a non-owner must not read the link: %d", r.Status)
		}
	}
	if r := s.client.Do("POST", "/v1/notes/"+noteA+"/link", nil); r.Status != 401 {
		t.Fatalf("a link needs a sign-in to make: %d", r.Status)
	}

	var link linkOut
	s.client.Do("POST", "/v1/notes/"+noteA+"/link", nil, s.alice...).JSON(t, &link)
	// the note goes to the trash: the link stops at once (and is back with the note)
	s.deleteNote(t, noteA)
	if r := s.client.Do("GET", "/v1/public/notes/"+link.Token, nil); r.Status != 404 {
		t.Fatalf("a deleted note's link answers 404: %d", r.Status)
	}
	// an address that never existed answers the same
	if r := s.client.Do("GET", "/v1/public/notes/"+strings.Repeat("A", 43), nil); r.Status != 404 {
		t.Fatalf("an unknown address answers 404: %d", r.Status)
	}
}
