//go:build integration

package httpapi_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"note/api/internal/yjs/yjstest"
)

type noteState struct {
	Note struct {
		ID         string     `json:"id"`
		Title      string     `json:"title"`
		Version    int64      `json:"version"`
		DeletedAt  *time.Time `json:"deleted_at"`
		PurgeAfter *time.Time `json:"purge_after"`
	} `json:"note"`
}

func (e notesEnv) call(t *testing.T, method, path string, who []string, extra ...string) (int, noteState, string) {
	t.Helper()
	resp := e.client.Do(method, path, nil, append(who, extra...)...)
	var ns noteState
	var eb errBody
	switch {
	case resp.Status == 200:
		resp.JSON(t, &ns)
	case resp.Status >= 400:
		resp.JSON(t, &eb)
	}
	return resp.Status, ns, eb.Error.Code
}

type feedRow struct {
	Seq     int64  `json:"seq"`
	Kind    string `json:"kind"`
	NoteID  string `json:"note_id"`
	Version int64  `json:"version"`
	Note    *struct {
		Title string `json:"title"`
	} `json:"note"`
}

func (e notesEnv) feed(t *testing.T, who []string) []feedRow {
	t.Helper()
	resp := e.client.Do("GET", "/v1/changes?cursor=0&limit=200", nil, who...)
	var out struct {
		Changes []feedRow `json:"changes"`
	}
	resp.JSON(t, &out)
	return out.Changes
}

func TestSoftDeleteHidesTheNoteForThirtyDaysAndLeavesATombstone(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	s, ns, _ := e.call(t, "DELETE", "/v1/notes/"+noteA, e.alice)
	if s != 200 || ns.Note.DeletedAt == nil || ns.Note.PurgeAfter == nil {
		t.Fatalf("delete: %d %+v", s, ns.Note)
	}
	if d := ns.Note.PurgeAfter.Sub(*ns.Note.DeletedAt); d != 30*24*time.Hour {
		t.Errorf("restorable for %v, want 30 days", d)
	}
	rows := e.feed(t, e.alice)
	last := rows[len(rows)-1]
	if last.Kind != "tombstone" || last.NoteID != noteA || last.Version != ns.Note.Version || last.Note == nil {
		t.Errorf("last change %+v, want a tombstone carrying the binned note", last)
	}
	// Hidden from the list, edits refused.
	resp := e.client.Do("GET", "/v1/notes", nil, e.alice...)
	if strings.Contains(string(resp.Body), noteA) {
		t.Error("a deleted note is still listed")
	}
	if s, _, code := e.doc(t, e.alice, noteA); s != 409 || code != "note_deleted" {
		t.Errorf("doc of a deleted note: %d %s", s, code)
	}
	// Deleting again changes nothing and answers the same note.
	s2, again, _ := e.call(t, "DELETE", "/v1/notes/"+noteA, e.alice)
	if s2 != 200 || again.Note.Version != ns.Note.Version || !again.Note.DeletedAt.Equal(*ns.Note.DeletedAt) {
		t.Errorf("second delete: %d %+v", s2, again.Note)
	}
	if n := len(e.feed(t, e.alice)); n != len(rows) {
		t.Errorf("a second delete added change rows (%d, was %d)", n, len(rows))
	}
	if got := e.gone.list(); len(got) != 1 || got[0] != noteA {
		t.Errorf("the live hub was told %v, want exactly [%s]", got, noteA)
	}
	// Another user cannot delete, restore or purge it, and learns nothing.
	e.create(t, e.alice, noteB)
	for _, p := range []string{"DELETE /v1/notes/", "POST /v1/notes/restore", "DELETE /v1/notes/permanent"} {
		method, rest, _ := strings.Cut(p, " ")
		path := strings.Replace(rest, "/v1/notes/", "/v1/notes/"+noteB+"/", 1)
		path = strings.TrimSuffix(path, "/")
		for _, id := range []string{noteB, "cccccccc-cccc-4ccc-8ccc-cccccccccccc"} {
			pp := strings.Replace(path, noteB, id, 1)
			if s, _, code := e.call(t, method, pp, e.bob); s != 404 || code != "forbidden_or_missing" {
				t.Errorf("bob %s %s: %d %s", method, pp, s, code)
			}
		}
	}
}

func TestOnlyTheOwnerRestoresAndTheTextIsIntact(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	updates := yjstest.Updates(t, "deletes-and-image")
	for _, u := range updates {
		e.push(t, e.alice, noteA, u, "")
	}
	_, before, _ := e.doc(t, e.alice, noteA)
	e.call(t, "DELETE", "/v1/notes/"+noteA, e.alice)

	if s, _, _ := e.call(t, "POST", "/v1/notes/"+noteA+"/restore", e.bob); s != 404 {
		t.Fatalf("bob restores: %d", s)
	}
	s, ns, _ := e.call(t, "POST", "/v1/notes/"+noteA+"/restore", e.alice)
	if s != 200 || ns.Note.DeletedAt != nil || ns.Note.PurgeAfter != nil {
		t.Fatalf("restore: %d %+v", s, ns.Note)
	}
	_, after, _ := e.doc(t, e.alice, noteA)
	if len(after.Updates) != len(before.Updates) || after.Head != before.Head {
		t.Fatalf("body changed by delete and restore")
	}
	for i := range after.Updates {
		if after.Updates[i] != before.Updates[i] {
			t.Fatalf("update %d changed", i)
		}
	}
	rows := e.feed(t, e.alice)
	if last := rows[len(rows)-1]; last.Kind != "upsert" || last.Note == nil || last.Version != ns.Note.Version {
		t.Errorf("after restore the feed ends with %+v", last)
	}
	// Restoring a live note is a no-op.
	s, again, _ := e.call(t, "POST", "/v1/notes/"+noteA+"/restore", e.alice)
	if s != 200 || again.Note.Version != ns.Note.Version {
		t.Errorf("restore of a live note: %d version %d", s, again.Note.Version)
	}
	// Editing works again.
	if s, _, code := e.push(t, e.alice, noteA, updates[0], ""); s != 200 {
		t.Errorf("push after restore: %d %s", s, code)
	}
}

func TestDeleteNowPurgesEverythingAtOnce(t *testing.T) {
	e := newNotesEnv(t)
	ctx := context.Background()
	resp := e.client.Do("POST", "/v1/notes", map[string]any{"id": noteA, "title": "secret plan", "tags": []string{"x"}}, append(e.alice, "Idempotency-Key", "make-a")...)
	if resp.Status != 201 {
		t.Fatalf("create: %d", resp.Status)
	}
	for _, u := range yjstest.Updates(t, "typing-history")[:20] {
		e.push(t, e.alice, noteA, u, "")
	}
	if _, err := e.pool.Exec(ctx, `INSERT INTO yjs_snapshots (note_id, data, upto_update_id, bytes) VALUES ($1, '\x0000', 0, 2)`, noteA); err != nil {
		t.Fatal(err)
	}
	resp = e.client.Do("DELETE", "/v1/notes/"+noteA+"/permanent", nil, append(e.alice, "Idempotency-Key", "purge-a")...)
	if resp.Status != 204 || len(resp.Body) != 0 {
		t.Fatalf("delete now: %d %s", resp.Status, resp.Body)
	}
	for table, q := range map[string]string{
		"updates":     `SELECT count(*) FROM yjs_updates WHERE note_id = $1`,
		"snapshot":    `SELECT count(*) FROM yjs_snapshots WHERE note_id = $1`,
		"idempotency": `SELECT count(*) FROM idempotency_keys WHERE note_id = $1 AND key <> 'purge-a'`,
	} {
		if n := e.count(t, q, noteA); n != 0 {
			t.Errorf("%s: %d rows left", table, n)
		}
	}
	var title, folder string
	var tags []string
	var purged bool
	if err := e.pool.QueryRow(ctx, `SELECT title, folder, tags, purged_at IS NOT NULL FROM notes WHERE id = $1`, noteA).Scan(&title, &folder, &tags, &purged); err != nil {
		t.Fatal(err)
	}
	if title != "" || folder != "" || len(tags) != 0 || !purged {
		t.Errorf("purged row keeps %q %q %v purged=%v", title, folder, tags, purged)
	}
	rows := e.feed(t, e.alice)
	if last := rows[len(rows)-1]; last.Kind != "purged" || last.NoteID != noteA || last.Note != nil {
		t.Errorf("feed ends with %+v, want a purged row", last)
	}
	// The stored idempotency answer of the purge itself holds nothing of the note.
	var stored string
	_ = e.pool.QueryRow(ctx, `SELECT coalesce(response::text, '') FROM idempotency_keys WHERE key = 'purge-a'`).Scan(&stored)
	if strings.Contains(stored, "secret") || strings.Contains(stored, "work") {
		t.Errorf("the purge's stored answer leaks the note: %s", stored)
	}
	// Exactly one audit line, with ids only.
	lines := strings.Split(strings.TrimSpace(e.auditOut.String()), "\n")
	if len(lines) != 1 || !strings.Contains(lines[0], `"audit_event":"note_deleted_now"`) || !strings.Contains(lines[0], noteA) || strings.Contains(lines[0], "secret") {
		t.Errorf("audit: %q", lines)
	}
	// A replay of the same request answers the same and does nothing more.
	resp = e.client.Do("DELETE", "/v1/notes/"+noteA+"/permanent", nil, append(e.alice, "Idempotency-Key", "purge-a")...)
	if resp.Status != 204 {
		t.Errorf("replay: %d", resp.Status)
	}
	if n := len(strings.Split(strings.TrimSpace(e.auditOut.String()), "\n")); n != 1 {
		t.Errorf("the replay wrote another audit line")
	}
}

func TestAPurgedIDAnswers410ForTheOwnerAndCanNeverBeUsedAgain(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	e.call(t, "DELETE", "/v1/notes/"+noteA+"/permanent", e.alice)
	u := yjstest.Updates(t, "formatted-sample")[0]
	checks := []struct {
		method, path string
		body         any
	}{
		{"GET", "/v1/notes/" + noteA + "/doc", nil},
		{"POST", "/v1/notes/" + noteA + "/updates", map[string]any{"update": b64(u)}},
		{"PATCH", "/v1/notes/" + noteA, map[string]any{"base_version": 1, "title": "again"}},
		{"DELETE", "/v1/notes/" + noteA, nil},
		{"POST", "/v1/notes/" + noteA + "/restore", nil},
		{"DELETE", "/v1/notes/" + noteA + "/permanent", nil},
	}
	for _, c := range checks {
		resp := e.client.Do(c.method, c.path, c.body, e.alice...)
		var eb errBody
		resp.JSON(t, &eb)
		if resp.Status != 410 || eb.Error.Code != "note_purged" {
			t.Errorf("owner %s %s: %d %s", c.method, c.path, resp.Status, eb.Error.Code)
		}
		resp = e.client.Do(c.method, c.path, c.body, e.bob...)
		resp.JSON(t, &eb)
		if resp.Status != 404 || eb.Error.Code != "forbidden_or_missing" {
			t.Errorf("bob %s %s: %d %s", c.method, c.path, resp.Status, eb.Error.Code)
		}
	}
	for name, who := range map[string][]string{"owner": e.alice, "another user": e.bob} {
		if s, _, eb := e.create(t, who, noteA); s != 409 || eb.Error.Code != "id_unavailable" {
			t.Errorf("%s re-creates a purged id: %d %s", name, s, eb.Error.Code)
		}
	}
}

func TestThePurgeJobUsesTheGivenClockAndSkipsRestoredNotes(t *testing.T) {
	e := newNotesEnv(t)
	ctx := context.Background()
	const noteC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
	const noteD = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
	for _, id := range []string{noteA, noteB, noteC, noteD} {
		e.create(t, e.alice, id)
		e.push(t, e.alice, id, yjstest.Updates(t, "formatted-sample")[0], "")
	}
	e.call(t, "DELETE", "/v1/notes/"+noteA, e.alice)
	e.call(t, "DELETE", "/v1/notes/"+noteB, e.alice)
	e.call(t, "DELETE", "/v1/notes/"+noteC, e.alice)
	e.call(t, "POST", "/v1/notes/"+noteC+"/restore", e.alice) // restored: never purged
	var deletedAt time.Time
	_ = e.pool.QueryRow(ctx, `SELECT deleted_at FROM notes WHERE id = $1`, noteA).Scan(&deletedAt)

	if n, err := e.life.PurgeDue(ctx, deletedAt.Add(29*24*time.Hour)); err != nil || n != 0 {
		t.Fatalf("day 29: purged %d (err %v)", n, err)
	}
	// Restoring is refused once the window has ended, even before the job ran.
	if _, err := e.pool.Exec(ctx, `UPDATE notes SET purge_after = now() - interval '1 second' WHERE id = $1`, noteB); err != nil {
		t.Fatal(err)
	}
	resp := e.client.Do("POST", "/v1/notes/"+noteB+"/restore", nil, e.alice...)
	var eb errBody
	resp.JSON(t, &eb)
	if resp.Status != 410 || eb.Error.Code != "note_purged" {
		t.Errorf("restore after the window: %d %s", resp.Status, eb.Error.Code)
	}
	n, err := e.life.PurgeDue(ctx, deletedAt.Add(31*24*time.Hour))
	if err != nil || n != 2 {
		t.Fatalf("day 31: purged %d (err %v), want 2", n, err)
	}
	for id, want := range map[string]bool{noteA: true, noteB: true, noteC: false, noteD: false} {
		var purged bool
		_ = e.pool.QueryRow(ctx, `SELECT purged_at IS NOT NULL FROM notes WHERE id = $1`, id).Scan(&purged)
		if purged != want {
			t.Errorf("%s purged=%v, want %v", id, purged, want)
		}
		if rows := e.count(t, `SELECT count(*) FROM yjs_updates WHERE note_id = $1`, id); (rows == 0) != want {
			t.Errorf("%s has %d update rows", id, rows)
		}
	}
	// One audit line for the run, with the count and the ids.
	lines := strings.Split(strings.TrimSpace(e.auditOut.String()), "\n")
	var rec map[string]string
	if len(lines) != 1 || json.Unmarshal([]byte(lines[0]), &rec) != nil || rec["audit_event"] != "notes_purged" || rec["count"] != "2" ||
		!strings.Contains(rec["note_ids"], noteA) || !strings.Contains(rec["note_ids"], noteB) {
		t.Errorf("audit: %q", lines)
	}
	// Running again purges nothing.
	if n, _ := e.life.PurgeDue(ctx, deletedAt.Add(60*24*time.Hour)); n != 0 {
		t.Errorf("second run purged %d", n)
	}
}

func TestLifecycleCallsAreIdempotent(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	s1, first, _ := e.call(t, "DELETE", "/v1/notes/"+noteA, e.alice, "Idempotency-Key", "del-1")
	e.call(t, "POST", "/v1/notes/"+noteA+"/restore", e.alice)
	// The replay returns the stored answer and does not delete the restored note again.
	s2, replay, _ := e.call(t, "DELETE", "/v1/notes/"+noteA, e.alice, "Idempotency-Key", "del-1")
	if s1 != 200 || s2 != 200 || replay.Note.Version != first.Note.Version {
		t.Fatalf("replay: %d/%d versions %d/%d", s1, s2, first.Note.Version, replay.Note.Version)
	}
	var deleted bool
	_ = e.pool.QueryRow(context.Background(), `SELECT deleted_at IS NOT NULL FROM notes WHERE id = $1`, noteA).Scan(&deleted)
	if deleted {
		t.Fatal("a replayed delete deleted the note again")
	}
	// The same key on another operation is refused.
	if s, _, code := e.call(t, "POST", "/v1/notes/"+noteA+"/restore", e.alice, "Idempotency-Key", "del-1"); s != 422 || code != "idempotency_mismatch" {
		t.Errorf("key reuse: %d %s", s, code)
	}
}
