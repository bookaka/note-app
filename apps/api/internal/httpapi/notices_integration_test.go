//go:build integration

package httpapi_test

import (
	"context"
	"strings"
	"testing"
	"time"
)

type noticeList struct {
	Items []struct {
		ID      string            `json:"id"`
		Kind    string            `json:"kind"`
		NoteID  *string           `json:"note_id"`
		Payload map[string]string `json:"payload"`
		ReadAt  *time.Time        `json:"read_at"`
	} `json:"items"`
	NextAfter *string `json:"next_after"`
}

func (e notesEnv) addNotice(t *testing.T, user, kind string, at time.Time) string {
	t.Helper()
	var id string
	if err := e.pool.QueryRow(context.Background(),
		`INSERT INTO notices (user_id, kind, note_id, payload, created_at) VALUES ($1, $2, $3, '{"code":"x"}', $4) RETURNING id::text`,
		user, kind, noteA, at).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func (e notesEnv) notices(t *testing.T, who []string, query string) noticeList {
	t.Helper()
	resp := e.client.Do("GET", "/v1/notices"+query, nil, who...)
	if resp.Status != 200 {
		t.Fatalf("list: %d %s", resp.Status, resp.Body)
	}
	var out noticeList
	resp.JSON(t, &out)
	return out
}

func TestNoticesAreListedNewestFirstAndCanBeMarkedRead(t *testing.T) {
	e := newNotesEnv(t)
	alice, bob := e.userID(t, "boss"), e.userID(t, "bob")
	base := time.Date(2026, 11, 14, 10, 0, 0, 0, time.UTC)
	var ids []string
	for i := 0; i < 5; i++ {
		ids = append(ids, e.addNotice(t, alice, "edit_to_deleted_note", base.Add(time.Duration(i)*time.Minute)))
	}
	bobs := e.addNotice(t, bob, "edit_to_deleted_note", base)

	all := e.notices(t, e.alice, "")
	if len(all.Items) != 5 || all.Items[0].ID != ids[4] || all.Items[4].ID != ids[0] || all.NextAfter != nil {
		t.Fatalf("list: %+v", all)
	}
	for _, n := range all.Items {
		if n.ID == bobs {
			t.Fatal("another user's notice is listed")
		}
		if n.Kind != "edit_to_deleted_note" || n.NoteID == nil || *n.NoteID != noteA || n.Payload["code"] != "x" || n.ReadAt != nil {
			t.Errorf("notice %+v", n)
		}
	}
	// Pages of two.
	var seen []string
	query := "?limit=2"
	for page := 0; page < 5; page++ {
		p := e.notices(t, e.alice, query)
		for _, n := range p.Items {
			seen = append(seen, n.ID)
		}
		if p.NextAfter == nil {
			break
		}
		query = "?limit=2&after=" + *p.NextAfter
	}
	if strings.Join(seen, ",") != strings.Join([]string{ids[4], ids[3], ids[2], ids[1], ids[0]}, ",") {
		t.Errorf("paged %v", seen)
	}

	// Mark read: once, again (no change), and the unread filter.
	for i := 0; i < 2; i++ {
		if resp := e.client.Do("POST", "/v1/notices/"+ids[4]+"/read", nil, e.alice...); resp.Status != 204 {
			t.Fatalf("mark read: %d", resp.Status)
		}
	}
	unread := e.notices(t, e.alice, "?unread=true")
	if len(unread.Items) != 4 {
		t.Errorf("%d unread, want 4", len(unread.Items))
	}
	for _, n := range unread.Items {
		if n.ID == ids[4] {
			t.Error("a read notice is listed as unread")
		}
	}
	if all := e.notices(t, e.alice, ""); all.Items[0].ReadAt == nil {
		t.Error("read_at not set")
	}
	if resp := e.client.Do("GET", "/v1/notices?unread=maybe", nil, e.alice...); resp.Status != 400 {
		t.Errorf("bad unread: %d", resp.Status)
	}
	if resp := e.client.Do("GET", "/v1/notices?after=garbage", nil, e.alice...); resp.Status != 400 {
		t.Errorf("bad cursor: %d", resp.Status)
	}
}

func TestAnotherUsersNoticeIsDeniedLikeAMissingOne(t *testing.T) {
	e := newNotesEnv(t)
	bob := e.userID(t, "bob")
	bobs := e.addNotice(t, bob, "edit_to_deleted_note", time.Now())
	for _, id := range []string{bobs, "99999999-9999-4999-8999-999999999999"} {
		resp := e.client.Do("POST", "/v1/notices/"+id+"/read", nil, e.alice...)
		var eb errBody
		resp.JSON(t, &eb)
		if resp.Status != 404 || eb.Error.Code != "forbidden_or_missing" {
			t.Errorf("alice marks %s: %d %s", id, resp.Status, eb.Error.Code)
		}
	}
	var read bool
	_ = e.pool.QueryRow(context.Background(), `SELECT read_at IS NOT NULL FROM notices WHERE id = $1`, bobs).Scan(&read)
	if read {
		t.Fatal("alice marked bob's notice read")
	}
	if got := e.notices(t, e.alice, ""); len(got.Items) != 0 {
		t.Fatalf("alice sees %d notices", len(got.Items))
	}
	if resp := e.client.Do("GET", "/v1/notices", nil); resp.Status != 401 {
		t.Errorf("no token: %d", resp.Status)
	}
}

// The notice made for an edit to a deleted note carries ids only, never the note's text.
func TestARealNoticeHoldsIdsOnly(t *testing.T) {
	e := newNotesEnv(t)
	resp := e.client.Do("POST", "/v1/notes", map[string]any{"id": noteA, "title": "very private title", "tags": []string{"secret-tag"}}, e.alice...)
	if resp.Status != 201 {
		t.Fatal(resp.Status)
	}
	e.deleteNote(t, noteA)
	resp = e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "title": "another private title"}, e.alice...)
	if resp.Status != 409 {
		t.Fatal(resp.Status)
	}
	raw := e.client.Do("GET", "/v1/notices", nil, e.alice...)
	body := string(raw.Body)
	for _, secret := range []string{"private", "hidden", "secret-tag"} {
		if strings.Contains(body, secret) {
			t.Errorf("the notice list contains %q: %s", secret, body)
		}
	}
	var list noticeList
	raw.JSON(t, &list)
	if len(list.Items) != 1 || list.Items[0].Payload["recovered_note_id"] == "" {
		t.Fatalf("notices: %s", body)
	}
}
