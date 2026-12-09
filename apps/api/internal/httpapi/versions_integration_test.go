//go:build integration

package httpapi_test

import (
	"context"
	"encoding/base64"
	"strconv"
	"strings"
	"testing"

	"note/api/internal/yjs"
	"note/api/internal/yjs/yjstest"
)

type versionsOut struct {
	Items []struct {
		ID      int64  `json:"id"`
		Preview string `json:"preview"`
		Authors []struct {
			Email string `json:"email"`
		} `json:"authors"`
	} `json:"items"`
}

// endSession makes the note's current editing session look 11 minutes old.
func (s sharesEnv) endSession(t *testing.T, note string) {
	t.Helper()
	if _, err := s.pool.Exec(context.Background(),
		`UPDATE note_edit_sessions SET started_at = now() - interval '20 minutes', last_at = now() - interval '11 minutes' WHERE note_id = $1`, note); err != nil {
		t.Fatal(err)
	}
}

func TestAVersionIsSavedWhenAnEditingSessionEndsAndReadersCanSeeIt(t *testing.T) {
	s := newSharesEnv(t)
	ctx := context.Background()
	s.create(t, s.alice, noteA)
	s.share(t, s.alice, noteA, s.bobID, s.team)
	updates := yjstest.Updates(t, "formatted-sample")

	// One session by alice (and bob joining it), then a pause, then a new edit.
	if st, _, _ := s.push(t, s.alice, noteA, updates[0], "a1"); st != 200 {
		t.Fatalf("push: %d", st)
	}
	var none versionsOut
	s.client.Do("GET", "/v1/notes/"+noteA+"/versions", nil, s.alice...).JSON(t, &none)
	if len(none.Items) != 0 {
		t.Fatalf("no version while the session runs: %+v", none)
	}
	other := yjstest.Updates(t, "typing-history")
	if st, _, code := s.push(t, s.bob, noteA, other[0], "b1"); st != 200 {
		t.Fatalf("bob push: %d %s", st, code)
	}
	s.endSession(t, noteA)
	if st, _, code := s.push(t, s.alice, noteA, other[1], "a2"); st != 200 {
		t.Fatalf("alice push after the pause: %d %s", st, code)
	}

	var list versionsOut
	r := s.client.Do("GET", "/v1/notes/"+noteA+"/versions", nil, s.bob...)
	r.JSON(t, &list)
	if r.Status != 200 || len(list.Items) != 1 {
		t.Fatalf("versions: %d %s", r.Status, r.Body)
	}
	v := list.Items[0]
	emails := []string{}
	for _, a := range v.Authors {
		emails = append(emails, a.Email)
	}
	if strings.Join(emails, ",") != "bob@example.test,owner@example.test" {
		t.Errorf("authors: %v", emails)
	}
	if !strings.Contains(v.Preview, "Tiếng Việt") {
		t.Errorf("preview: %q", v.Preview)
	}

	// The version is the body as it was before the pause: the two first updates, not the third.
	var got struct {
		State string `json:"state"`
	}
	s.client.Do("GET", "/v1/notes/"+noteA+"/versions/"+itoa(v.ID), nil, s.alice...).JSON(t, &got)
	state, err := base64.StdEncoding.DecodeString(got.State)
	if err != nil {
		t.Fatal(err)
	}
	engine := yjs.New()
	want, _ := engine.Merge([][]byte{updates[0], other[0]})
	wantText, _ := engine.PlainText(want, "content")
	gotText, _ := engine.PlainText(state, "content")
	if gotText != wantText {
		t.Errorf("version text differs:\n got %q\nwant %q", gotText, wantText)
	}

	// Strangers learn nothing; a bad id is not found.
	if r := s.client.Do("GET", "/v1/notes/"+noteA+"/versions", nil, s.carol...); r.Status != 404 {
		t.Errorf("stranger list: %d", r.Status)
	}
	if r := s.client.Do("GET", "/v1/notes/"+noteA+"/versions/"+itoa(v.ID), nil, s.carol...); r.Status != 404 {
		t.Errorf("stranger get: %d", r.Status)
	}
	if r := s.client.Do("GET", "/v1/notes/"+noteA+"/versions/999999", nil, s.alice...); r.Status != 404 {
		t.Errorf("missing version: %d", r.Status)
	}

	// At most 50 are kept: 55 older rows plus a new session end leave 50.
	if _, err := s.pool.Exec(ctx,
		`INSERT INTO note_versions (note_id, data, bytes, started_at, ended_at)
		 SELECT $1::uuid, '\x00'::bytea, 1, now() - interval '1 day', now() - interval '1 day' FROM generate_series(1, 55)`, noteA); err != nil {
		t.Fatal(err)
	}
	s.endSession(t, noteA)
	if st, _, code := s.push(t, s.alice, noteA, other[2], "a3"); st != 200 {
		t.Fatalf("push: %d %s", st, code)
	}
	var n int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM note_versions WHERE note_id = $1`, noteA).Scan(&n); err != nil || n != 50 {
		t.Errorf("kept versions: %d %v", n, err)
	}

	// Purge takes the history with it.
	if r := s.client.Do("DELETE", "/v1/notes/"+noteA+"/permanent", nil, s.alice...); r.Status != 204 {
		t.Fatalf("purge: %d", r.Status)
	}
	if err := s.pool.QueryRow(ctx,
		`SELECT (SELECT count(*) FROM note_versions WHERE note_id = $1) + (SELECT count(*) FROM note_edit_sessions WHERE note_id = $1)`, noteA).Scan(&n); err != nil || n != 0 {
		t.Errorf("history after purge: %d %v", n, err)
	}
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }
