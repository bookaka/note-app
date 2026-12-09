//go:build integration

package httpapi_test

import (
	"strings"
	"testing"
)

type commentOut struct {
	ID     string `json:"id"`
	Author *struct {
		UserID string `json:"user_id"`
		Email  string `json:"email"`
	} `json:"author"`
	Body    *string `json:"body"`
	Removed bool    `json:"removed"`
}

type commentsOut struct {
	Items []commentOut `json:"items"`
}

func (s sharesEnv) comment(t *testing.T, who []string, note, body string, mentions ...string) (int, commentOut) {
	t.Helper()
	if mentions == nil {
		mentions = []string{}
	}
	resp := s.client.Do("POST", "/v1/notes/"+note+"/comments", map[string]any{"body": body, "mentions": mentions}, who...)
	var out commentOut
	if resp.Status == 201 {
		resp.JSON(t, &out)
	}
	return resp.Status, out
}

// P11: whoever can read a note can comment and see the comments; mentions reach only people who
// can read the note; the author or the owner may remove a comment; purge takes them all.
func TestCommentsFollowTheNotesPermissions(t *testing.T) {
	s := newSharesEnv(t)
	s.create(t, s.alice, noteA)
	s.share(t, s.alice, noteA, s.bobID, s.team)

	// Bob (a recipient) comments and mentions alice, carol (no access) and himself.
	st, c := s.comment(t, s.bob, noteA, "  Xem lại mục 2 nhé @owner  ", s.aliceID, s.carolID, s.bobID, "not-a-uuid")
	if st != 201 || c.Body == nil || *c.Body != "Xem lại mục 2 nhé @owner" || c.Author.Email != "bob@example.test" {
		t.Fatalf("add: %d %+v", st, c)
	}
	if n := s.notices(t, s.alice, ""); len(n.Items) != 1 || n.Items[0].Kind != "mentioned" ||
		n.Items[0].Payload["comment_id"] != c.ID || n.Items[0].Payload["author_id"] != s.bobID {
		t.Errorf("alice's notices: %+v", n)
	}
	if n := s.notices(t, s.carol, ""); len(n.Items) != 0 {
		t.Errorf("carol (no access) was notified: %+v", n)
	}
	if n := s.notices(t, s.bob, ""); len(n.Items) != 0 {
		t.Errorf("bob was notified of his own mention: %+v", n)
	}
	// Alice's devices learn of the notice from the feed.
	found := false
	for _, ch := range s.feed(t, s.alice).Changes {
		found = found || (ch.Kind == "notice" && ch.NoteID == noteA)
	}
	if !found {
		t.Error("no notice row in alice's feed")
	}

	// People to mention: the owner and the recipient, not carol.
	var people struct {
		Items []struct {
			Email string `json:"email"`
		} `json:"items"`
	}
	s.client.Do("GET", "/v1/notes/"+noteA+"/people", nil, s.bob...).JSON(t, &people)
	var emails []string
	for _, p := range people.Items {
		emails = append(emails, p.Email)
	}
	if strings.Join(emails, ",") != "bob@example.test,owner@example.test" {
		t.Errorf("people: %v", emails)
	}

	// Carol sees nothing and cannot comment.
	for _, r := range []struct{ m, p string }{
		{"GET", "/v1/notes/" + noteA + "/comments"}, {"GET", "/v1/notes/" + noteA + "/people"},
		{"DELETE", "/v1/notes/" + noteA + "/comments/" + c.ID},
	} {
		if resp := s.client.Do(r.m, r.p, nil, s.carol...); resp.Status != 404 {
			t.Errorf("carol %s %s: %d", r.m, r.p, resp.Status)
		}
	}
	if st, _ := s.comment(t, s.carol, noteA, "hi"); st != 404 {
		t.Errorf("carol comment: %d", st)
	}
	if st, _ := s.comment(t, s.alice, noteA, strings.Repeat("a", 2001)); st != 400 {
		t.Errorf("long comment: %d", st)
	}
	if st, _ := s.comment(t, s.alice, noteA, "   "); st != 400 {
		t.Errorf("empty comment: %d", st)
	}

	// Alice's comment cannot be removed by bob; bob's own can; the owner can remove anyone's.
	_, mine := s.comment(t, s.alice, noteA, "Ok")
	if resp := s.client.Do("DELETE", "/v1/notes/"+noteA+"/comments/"+mine.ID, nil, s.bob...); resp.Status != 403 {
		t.Errorf("bob removes alice's: %d", resp.Status)
	}
	if resp := s.client.Do("DELETE", "/v1/notes/"+noteA+"/comments/"+c.ID, nil, s.alice...); resp.Status != 204 {
		t.Errorf("owner removes bob's: %d", resp.Status)
	}
	if resp := s.client.Do("DELETE", "/v1/notes/"+noteA+"/comments/"+c.ID, nil, s.alice...); resp.Status != 404 {
		t.Errorf("removed twice: %d", resp.Status)
	}
	var list commentsOut
	s.client.Do("GET", "/v1/notes/"+noteA+"/comments", nil, s.bob...).JSON(t, &list)
	if len(list.Items) != 2 || !list.Items[0].Removed || list.Items[0].Body != nil || list.Items[1].Body == nil {
		t.Errorf("list: %+v", list)
	}

	// After a revoke, bob loses the comments too.
	if resp := s.client.Do("DELETE", "/v1/notes/"+noteA+"/shares/"+s.bobID, nil, s.alice...); resp.Status != 204 {
		t.Fatalf("revoke: %d", resp.Status)
	}
	if resp := s.client.Do("GET", "/v1/notes/"+noteA+"/comments", nil, s.bob...); resp.Status != 404 {
		t.Errorf("revoked bob lists: %d", resp.Status)
	}

	// Purge removes every comment (they hold text).
	if resp := s.client.Do("DELETE", "/v1/notes/"+noteA+"/permanent", nil, s.alice...); resp.Status != 204 {
		t.Fatalf("purge: %d", resp.Status)
	}
	if n := s.count(t, `SELECT count(*) FROM note_comments WHERE note_id = $1`, noteA); n != 0 {
		t.Errorf("comments after purge: %d", n)
	}
}
