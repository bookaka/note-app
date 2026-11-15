//go:build integration

package httpapi_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"note/api/internal/permission"
	"note/api/internal/yjs/yjstest"
)

type recoveredErr struct {
	Error struct {
		Code      string `json:"code"`
		Recovered string `json:"recovered_note_id"`
	} `json:"error"`
}

func (e notesEnv) deleteNote(t *testing.T, id string) {
	t.Helper()
	if s, _, _ := e.call(t, "DELETE", "/v1/notes/"+id, e.alice); s != 200 {
		t.Fatalf("delete: %d", s)
	}
}

func TestAnUpdateToADeletedNoteGoesToARecoveredCopy(t *testing.T) {
	e := newNotesEnv(t)
	ctx := context.Background()
	e.create(t, e.alice, noteA)
	updates := yjstest.Updates(t, "concurrent-same-paragraph")
	e.push(t, e.alice, noteA, updates[0], "base")
	e.deleteNote(t, noteA)
	var versionBefore int
	_ = e.pool.QueryRow(ctx, `SELECT version FROM notes WHERE id = $1`, noteA).Scan(&versionBefore)
	feedBefore := len(e.feed(t, e.alice))

	resp := e.client.Do("POST", "/v1/notes/"+noteA+"/updates", map[string]any{"update": b64(updates[1]), "ref": "offline-1"}, e.alice...)
	var re recoveredErr
	resp.JSON(t, &re)
	if resp.Status != 409 || re.Error.Code != "note_deleted" || re.Error.Recovered == "" {
		t.Fatalf("got %d %+v", resp.Status, re.Error)
	}
	copyID := re.Error.Recovered

	// Nothing reached the deleted note.
	var version int
	var deleted bool
	_ = e.pool.QueryRow(ctx, `SELECT version, deleted_at IS NOT NULL FROM notes WHERE id = $1`, noteA).Scan(&version, &deleted)
	if version != versionBefore || !deleted || e.count(t, `SELECT count(*) FROM yjs_updates WHERE note_id = $1`, noteA) != 1 {
		t.Fatalf("the deleted note changed: version %d (was %d), deleted %v", version, versionBefore, deleted)
	}
	// The copy: owned by the editor, titled, holding the original body byte for byte plus the edit.
	var owner, title, from string
	_ = e.pool.QueryRow(ctx, `SELECT owner_id::text, title, recovered_from::text FROM notes WHERE id = $1`, copyID).Scan(&owner, &title, &from)
	if title != "Recovered: first" || from != noteA {
		t.Errorf("copy: title %q from %q", title, from)
	}
	s, d, _ := e.doc(t, e.alice, copyID)
	if s != 200 || len(d.Updates) != 2 || d.Updates[0] != b64(updates[0]) || d.Updates[1] != b64(updates[1]) {
		t.Fatalf("copy body: %d %d updates", s, len(d.Updates))
	}
	// A notice for the owner, ids only.
	var kind, payload, noticeNote string
	if err := e.pool.QueryRow(ctx, `SELECT kind, payload::text, note_id::text FROM notices`).Scan(&kind, &payload, &noticeNote); err != nil {
		t.Fatal(err)
	}
	var p map[string]string
	_ = json.Unmarshal([]byte(payload), &p)
	if kind != "edit_to_deleted_note" || noticeNote != noteA || p["recovered_note_id"] != copyID || strings.Contains(payload, "first") {
		t.Errorf("notice %s %s %s", kind, noticeNote, payload)
	}
	// Change rows: the copy (created, then the edit) and the notice.
	rows := e.feed(t, e.alice)[feedBefore:]
	kinds := []string{}
	for _, r := range rows {
		kinds = append(kinds, r.Kind+":"+map[bool]string{true: "copy", false: "orig"}[r.NoteID == copyID])
	}
	if strings.Join(kinds, ",") != "upsert:copy,notice:orig,upsert:copy" {
		t.Errorf("change rows %v", kinds)
	}

	// A retry, another update and a second device all land in the same copy: one copy, one notice.
	other := tokenFor(t, e.authEnv, "owner@example.test", ownerPassword)
	for _, try := range []struct {
		who []string
		u   []byte
	}{{e.alice, updates[1]}, {e.alice, updates[2]}, {other, updates[2]}} {
		resp := e.client.Do("POST", "/v1/notes/"+noteA+"/updates", map[string]any{"update": b64(try.u)}, try.who...)
		resp.JSON(t, &re)
		if resp.Status != 409 || re.Error.Recovered != copyID {
			t.Errorf("again: %d recovered %q, want %q", resp.Status, re.Error.Recovered, copyID)
		}
	}
	if n := e.count(t, `SELECT count(*) FROM notes WHERE recovered_from = $1`, noteA); n != 1 {
		t.Errorf("%d copies, want 1", n)
	}
	if n := e.count(t, `SELECT count(*) FROM notices`); n != 1 {
		t.Errorf("%d notices, want 1", n)
	}
	if got := strings.ReplaceAll(e.copyText(t, copyID), "\n", ""); got != yjstest.Text(t, "concurrent-same-paragraph") {
		t.Errorf("the copy holds %q", got)
	}
}

func (e notesEnv) copyText(t *testing.T, id string) string {
	t.Helper()
	var alice string
	_ = e.pool.QueryRow(context.Background(), `SELECT id::text FROM users WHERE username = 'boss'`).Scan(&alice)
	scope, _ := permission.ScopeFor(alice)
	var text string
	st, err := e.body.Read(context.Background(), scope, id)
	if err != nil {
		t.Fatal(err)
	}
	merged, err := e.body.Engine().Merge(st.Parts())
	if err != nil {
		t.Fatal(err)
	}
	text, err = e.body.Engine().PlainText(merged, "content")
	if err != nil {
		t.Fatal(err)
	}
	return text
}

func TestAMetadataPatchToADeletedNoteGoesToTheSameCopy(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	e.deleteNote(t, noteA)
	resp := e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "title": "renamed offline", "tags": []string{"t"}}, e.alice...)
	var re recoveredErr
	resp.JSON(t, &re)
	if resp.Status != 409 || re.Error.Code != "note_deleted" || re.Error.Recovered == "" {
		t.Fatalf("patch: %d %+v", resp.Status, re.Error)
	}
	var title string
	var tags []string
	_ = e.pool.QueryRow(context.Background(), `SELECT title, tags FROM notes WHERE id = $1`, re.Error.Recovered).Scan(&title, &tags)
	if title != "Recovered: renamed offline" || len(tags) != 1 {
		t.Errorf("copy %q %v", title, tags)
	}
	var origTitle string
	_ = e.pool.QueryRow(context.Background(), `SELECT title FROM notes WHERE id = $1`, noteA).Scan(&origTitle)
	if origTitle != "first" {
		t.Errorf("the deleted note was renamed to %q", origTitle)
	}
	// A body update afterwards goes to the same copy.
	resp = e.client.Do("POST", "/v1/notes/"+noteA+"/updates", map[string]any{"update": b64(yjstest.Updates(t, "formatted-sample")[0])}, e.alice...)
	var again recoveredErr
	resp.JSON(t, &again)
	if again.Error.Recovered != re.Error.Recovered {
		t.Errorf("second copy %q, want %q", again.Error.Recovered, re.Error.Recovered)
	}
}

func TestEditsToAPurgedNoteAnswer410AndMakeNoCopy(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	e.call(t, "DELETE", "/v1/notes/"+noteA+"/permanent", e.alice)
	if s, _, code := e.push(t, e.alice, noteA, yjstest.Updates(t, "formatted-sample")[0], ""); s != 410 || code != "note_purged" {
		t.Errorf("update: %d %s", s, code)
	}
	resp := e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "title": "x"}, e.alice...)
	if resp.Status != 410 {
		t.Errorf("patch: %d", resp.Status)
	}
	if n := e.count(t, `SELECT count(*) FROM notes WHERE recovered_from IS NOT NULL`); n != 0 {
		t.Errorf("%d copies of a purged note", n)
	}
	// Another user's edit to a deleted note is "not found" and makes nothing.
	e.create(t, e.alice, noteB)
	e.deleteNote(t, noteB)
	if s, _, code := e.push(t, e.bob, noteB, yjstest.Updates(t, "formatted-sample")[0], ""); s != 404 || code != "forbidden_or_missing" {
		t.Errorf("bob: %d %s", s, code)
	}
	if n := e.count(t, `SELECT count(*) FROM notes WHERE recovered_from IS NOT NULL`); n != 0 {
		t.Errorf("a stranger's edit made a copy")
	}
}

func TestPurgeRemovesTheNoticesAboutTheNoteButNotTheCopy(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	e.deleteNote(t, noteA)
	resp := e.client.Do("POST", "/v1/notes/"+noteA+"/updates", map[string]any{"update": b64(yjstest.Updates(t, "formatted-sample")[0])}, e.alice...)
	var re recoveredErr
	resp.JSON(t, &re)
	e.call(t, "DELETE", "/v1/notes/"+noteA+"/permanent", e.alice)
	if n := e.count(t, `SELECT count(*) FROM notices`); n != 0 {
		t.Errorf("%d notices left after the purge", n)
	}
	if s, _, _ := e.doc(t, e.alice, re.Error.Recovered); s != 200 {
		t.Errorf("the recovered copy is gone too: %d", s)
	}
}
