//go:build integration

package httpapi_test

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"note/api/internal/changelog"
	"note/api/internal/notes"
	"note/api/internal/permission"
)

const (
	noteA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	noteB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
)

type noteBody struct {
	Note struct {
		ID       string   `json:"id"`
		Title    string   `json:"title"`
		FolderID *string  `json:"folder_id"`
		Tags     []string `json:"tags"`
		Version  int64    `json:"version"`
	} `json:"note"`
	Superseded bool `json:"superseded"`
}

type errBody struct {
	Error struct {
		Code string `json:"code"`
	} `json:"error"`
}

func tokenFor(t *testing.T, e authEnv, email, password string) []string {
	t.Helper()
	resp := login(t, e, email, password)
	if resp.Status != 200 {
		t.Fatalf("login: %d %s", resp.Status, resp.Body)
	}
	var out loginOut
	resp.JSON(t, &out)
	return bearer(out.AccessToken)
}

type notesEnv struct {
	authEnv
	alice, bob []string
	aliceID    string
}

func newNotesEnv(t *testing.T) notesEnv {
	t.Helper()
	e := newAuthEnv(t)
	bobID := addUser(t, e.pool, "bob@example.test", "bob", ownerPassword, false)
	_ = bobID
	return notesEnv{authEnv: e, alice: tokenFor(t, e, "owner@example.test", ownerPassword), bob: tokenFor(t, e, "bob@example.test", ownerPassword)}
}

func (e notesEnv) create(t *testing.T, who []string, id string, extra ...string) (int, noteBody, errBody) {
	t.Helper()
	resp := e.client.Do("POST", "/v1/notes", map[string]any{"id": id, "title": "first"}, append(who, extra...)...)
	var nb noteBody
	var eb errBody
	if resp.Status < 300 {
		resp.JSON(t, &nb)
	} else {
		resp.JSON(t, &eb)
	}
	return resp.Status, nb, eb
}

func TestCreateListAndPatchAreOwnedByTheCaller(t *testing.T) {
	e := newNotesEnv(t)
	st, nb, _ := e.create(t, e.alice, noteA)
	if st != http.StatusCreated || nb.Note.Version != 1 || nb.Note.Title != "first" || nb.Note.Tags == nil {
		t.Fatalf("create: %d %+v", st, nb)
	}
	resp := e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "title": "second", "tags": []string{"x"}}, e.alice...)
	var p noteBody
	resp.JSON(t, &p)
	if resp.Status != 200 || p.Note.Version != 2 || p.Note.Title != "second" || p.Superseded || p.Note.FolderID != nil {
		t.Fatalf("patch: %d %s", resp.Status, resp.Body)
	}
	var list struct {
		Items []struct{ ID string } `json:"items"`
	}
	e.client.Do("GET", "/v1/notes", nil, e.alice...).JSON(t, &list)
	if len(list.Items) != 1 {
		t.Fatalf("alice list: %+v", list)
	}
	e.client.Do("GET", "/v1/notes", nil, e.bob...).JSON(t, &list)
	if len(list.Items) != 0 {
		t.Fatalf("bob must see nothing: %+v", list)
	}
}

func TestAStrangerCannotPatchAndSeesTheSameAnswerAsForAMissingNote(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	body := map[string]any{"base_version": 1, "title": "hijack"}
	r1 := e.client.Do("PATCH", "/v1/notes/"+noteA, body, e.bob...)
	r2 := e.client.Do("PATCH", "/v1/notes/"+noteB, body, e.bob...)
	if r1.Status != 404 || r2.Status != 404 {
		t.Fatalf("statuses %d %d", r1.Status, r2.Status)
	}
	var a, b errBody
	r1.JSON(t, &a)
	r2.JSON(t, &b)
	if a.Error.Code != "forbidden_or_missing" || a != b {
		t.Errorf("answers differ: %s vs %s", r1.Body, r2.Body)
	}
	var title string
	if err := e.pool.QueryRow(context.Background(), `SELECT title FROM notes WHERE id = $1`, noteA).Scan(&title); err != nil || title != "first" {
		t.Errorf("the note changed: %q %v", title, err)
	}
}

func TestCreatingAnIdTakenByAnotherOrPurgedRevealsNothing(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	// Bob tries alice's id.
	st, _, eb := e.create(t, e.bob, noteA)
	if st != 409 || eb.Error.Code != "id_unavailable" {
		t.Fatalf("foreign id: %d %+v", st, eb)
	}
	// Alice's own duplicate is a plain conflict.
	st, _, eb = e.create(t, e.alice, noteA)
	if st != 409 || eb.Error.Code != "conflict" {
		t.Fatalf("own duplicate: %d %+v", st, eb)
	}
	// A purged id of alice's is unavailable too (never reused).
	if _, err := e.pool.Exec(context.Background(), `UPDATE notes SET deleted_at = now(), purge_after = now(), purged_at = now() WHERE id = $1`, noteA); err != nil {
		t.Fatal(err)
	}
	st, _, eb = e.create(t, e.alice, noteA)
	if st != 409 || eb.Error.Code != "id_unavailable" {
		t.Fatalf("purged id: %d %+v", st, eb)
	}
}

func TestIdempotencyReplayMismatchAndConcurrency(t *testing.T) {
	e := newNotesEnv(t)
	h := []string{"Idempotency-Key", "k-1"}
	st, first, _ := e.create(t, e.alice, noteA, h...)
	if st != 201 {
		t.Fatalf("first: %d", st)
	}
	// Same key, same request: the stored answer, no second change.
	st, again, _ := e.create(t, e.alice, noteA, h...)
	if st != 201 || again.Note.Version != first.Note.Version {
		t.Fatalf("replay: %d %+v", st, again)
	}
	// The same id in another letter case is the same request.
	if st, _, _ := e.create(t, e.alice, strings.ToUpper(noteA), h...); st != 201 {
		t.Fatalf("upper-case replay: %d", st)
	}
	// Same key, different request.
	resp := e.client.Do("POST", "/v1/notes", map[string]any{"id": noteB}, append(e.alice, h...)...)
	var eb errBody
	resp.JSON(t, &eb)
	if resp.Status != 422 || eb.Error.Code != "idempotency_mismatch" {
		t.Fatalf("mismatch: %d %s", resp.Status, resp.Body)
	}
	// A patch replay returns the stored answer even after the note moved on.
	ph := []string{"Idempotency-Key", "p-1"}
	body := map[string]any{"base_version": 1, "title": "one"}
	r1 := e.client.Do("PATCH", "/v1/notes/"+noteA, body, append(e.alice, ph...)...)
	e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 2, "title": "two"}, e.alice...)
	r2 := e.client.Do("PATCH", "/v1/notes/"+noteA, body, append(e.alice, ph...)...)
	if r1.Status != 200 || string(r1.Body) != string(r2.Body) {
		t.Fatalf("patch replay differs:\n%s\n%s", r1.Body, r2.Body)
	}
	var v int
	_ = e.pool.QueryRow(context.Background(), `SELECT version FROM notes WHERE id = $1`, noteA).Scan(&v)
	if v != 3 {
		t.Errorf("the replay must not write again: version %d", v)
	}
	// Another user's identical key is independent.
	if st, _, _ := e.create(t, e.bob, noteB, h...); st != 201 {
		t.Errorf("keys are per user: %d", st)
	}

	// Concurrent requests with one key make one note.
	var wg sync.WaitGroup
	statuses := make([]int, 8)
	for i := range statuses {
		wg.Add(1)
		go func() {
			defer wg.Done()
			statuses[i], _, _ = e.create(t, e.alice, "cccccccc-cccc-4ccc-8ccc-cccccccccccc", "Idempotency-Key", "same")
		}()
	}
	wg.Wait()
	for _, s := range statuses {
		if s != 201 {
			t.Errorf("every concurrent call with one key must answer 201: %v", statuses)
			break
		}
	}
	var n int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM change_log WHERE note_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'`).Scan(&n)
	if n != 1 {
		t.Errorf("one change row expected, got %d", n)
	}
}

func TestLastWriteWinsAndSupersededIsReported(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "title": "from device 1"}, e.alice...)
	resp := e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "title": "from device 2"}, e.alice...)
	var p noteBody
	resp.JSON(t, &p)
	if resp.Status != 200 || !p.Superseded || p.Note.Title != "from device 2" || p.Note.Version != 3 {
		t.Fatalf("%d %s", resp.Status, resp.Body)
	}
}

func TestPatchOfADeletedOrPurgedNoteSaysSoToTheOwner(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	ctx := context.Background()
	_, _ = e.pool.Exec(ctx, `UPDATE notes SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1`, noteA)
	body := map[string]any{"base_version": 1, "title": "x"}
	var eb errBody
	r := e.client.Do("PATCH", "/v1/notes/"+noteA, body, e.alice...)
	r.JSON(t, &eb)
	if r.Status != 409 || eb.Error.Code != "note_deleted" {
		t.Fatalf("deleted: %d %s", r.Status, r.Body)
	}
	_, _ = e.pool.Exec(ctx, `UPDATE notes SET purged_at = now() WHERE id = $1`, noteA)
	r = e.client.Do("PATCH", "/v1/notes/"+noteA, body, e.alice...)
	r.JSON(t, &eb)
	if r.Status != 410 || eb.Error.Code != "note_purged" {
		t.Fatalf("purged: %d %s", r.Status, r.Body)
	}
}

func TestNoteInputLimitsAndShapes(t *testing.T) {
	e := newNotesEnv(t)
	long := func(n int) string { return strings.Repeat("a", n) }
	tags := make([]string, 51)
	for i := range tags {
		tags[i] = fmt.Sprint("t", i)
	}
	cases := []struct {
		name string
		body map[string]any
	}{
		{"bad id", map[string]any{"id": "nope"}},
		{"long title", map[string]any{"id": noteA, "title": long(501)}},
		{"folder text", map[string]any{"id": noteA, "folder": "work"}},
		{"bad folder_id", map[string]any{"id": noteA, "folder_id": "work"}},
		{"too many tags", map[string]any{"id": noteA, "tags": tags}},
		{"empty tag", map[string]any{"id": noteA, "tags": []string{""}}},
		{"long tag", map[string]any{"id": noteA, "tags": []string{long(65)}}},
		{"nul in title", map[string]any{"id": noteA, "title": "a\x00b"}},
	}
	for _, c := range cases {
		resp := e.client.Do("POST", "/v1/notes", c.body, e.alice...)
		if resp.Status != 400 {
			t.Errorf("%s: %d %s", c.name, resp.Status, resp.Body)
		}
	}
	// Limits are inclusive.
	ok := e.client.Do("POST", "/v1/notes", map[string]any{"id": noteA, "title": long(500), "tags": []string{long(64)}}, e.alice...)
	if ok.Status != 201 {
		t.Errorf("limit values: %d %s", ok.Status, ok.Body)
	}
	if r := e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"title": "x"}, e.alice...); r.Status != 400 {
		t.Errorf("missing base_version: %d", r.Status)
	}
	if r := e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": -1}, e.alice...); r.Status != 400 {
		t.Errorf("negative base_version: %d", r.Status)
	}
	for _, key := range []string{"has space", strings.Repeat("k", 65), "ü"} {
		r := e.client.DoUnchecked("POST", "/v1/notes", map[string]any{"id": noteB}, append(e.alice, "Idempotency-Key", key)...)
		if r.Status != 400 {
			t.Errorf("key %q: %d", key, r.Status)
		}
	}
}

func TestListPagesThroughAllNotes(t *testing.T) {
	e := newNotesEnv(t)
	for i := 0; i < 5; i++ {
		id := fmt.Sprintf("00000000-0000-4000-8000-%012d", i+1)
		if st, _, _ := e.create(t, e.alice, id); st != 201 {
			t.Fatal(st)
		}
	}
	var seen []string
	after := ""
	for page := 0; page < 10; page++ {
		path := "/v1/notes?limit=2"
		if after != "" {
			path += "&after=" + after
		}
		var out struct {
			Items     []struct{ ID string } `json:"items"`
			NextAfter *string               `json:"next_after"`
		}
		e.client.Do("GET", path, nil, e.alice...).JSON(t, &out)
		for _, it := range out.Items {
			seen = append(seen, it.ID)
		}
		if out.NextAfter == nil {
			break
		}
		after = *out.NextAfter
	}
	if len(seen) != 5 {
		t.Fatalf("saw %v", seen)
	}
	if r := e.client.Do("GET", "/v1/notes?after=%21%21", nil, e.alice...); r.Status != 400 {
		t.Errorf("bad cursor: %d %s", r.Status, r.Body)
	}
}

func TestNotesNeedASignedInUser(t *testing.T) {
	e := newNotesEnv(t)
	for _, c := range [][2]string{{"POST", "/v1/notes"}, {"GET", "/v1/notes"}, {"PATCH", "/v1/notes/" + noteA}} {
		if r := e.client.Do(c[0], c[1], map[string]any{"id": noteA, "base_version": 1}); r.Status != 401 {
			t.Errorf("%v: %d", c, r.Status)
		}
	}
}

func TestOldIdempotencyKeysAreCleaned(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA, "Idempotency-Key", "old")
	_, _ = e.pool.Exec(context.Background(), `UPDATE idempotency_keys SET created_at = now() - interval '8 days'`)
	e.create(t, e.alice, noteB, "Idempotency-Key", "new")
	got, err := notes.New(e.pool, permission.New()).DeleteOldIdempotencyKeys(context.Background(), time.Now().Add(-7*24*time.Hour))
	if err != nil || got != 1 {
		t.Fatalf("cleaned %d, %v", got, err)
	}
	var left int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM idempotency_keys`).Scan(&left)
	if left != 1 {
		t.Fatalf("left %d", left)
	}
}

type changesBody struct {
	Changes []struct {
		Seq      int64           `json:"seq"`
		Entity   string          `json:"entity"`
		FolderID string          `json:"folder_id"`
		Kind     string          `json:"kind"`
		NoteID   string          `json:"note_id"`
		Version  int64           `json:"version"`
		Note     *map[string]any `json:"note"`
	} `json:"changes"`
	NextCursor int64 `json:"next_cursor"`
	HasMore    bool  `json:"has_more"`
}

func (e notesEnv) changes(t *testing.T, who []string, query string) changesBody {
	t.Helper()
	resp := e.client.Do("GET", "/v1/changes"+query, nil, who...)
	if resp.Status != 200 {
		t.Fatalf("changes: %d %s", resp.Status, resp.Body)
	}
	var out changesBody
	resp.JSON(t, &out)
	return out
}

func TestChangeFeedPagesInOrderAndOnlyShowsTheCallersRows(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "title": "two"}, e.alice...)
	e.create(t, e.bob, noteB)
	e.create(t, e.alice, "cccccccc-cccc-4ccc-8ccc-cccccccccccc")

	all := e.changes(t, e.alice, "")
	if len(all.Changes) != 3 || all.HasMore || all.NextCursor != all.Changes[2].Seq {
		t.Fatalf("alice's feed: %+v", all)
	}
	for i := 1; i < len(all.Changes); i++ {
		if all.Changes[i].Seq <= all.Changes[i-1].Seq {
			t.Fatalf("not in order: %+v", all)
		}
	}
	for _, c := range all.Changes {
		if c.NoteID == noteB {
			t.Fatal("bob's note leaked into alice's feed")
		}
	}
	if all.Changes[1].Version != 2 || all.Changes[1].Note == nil || (*all.Changes[1].Note)["title"] != "two" {
		t.Errorf("the patch row: %+v", all.Changes[1])
	}

	// Paging with limit 2, then resume from next_cursor.
	p1 := e.changes(t, e.alice, "?limit=2")
	if len(p1.Changes) != 2 || !p1.HasMore || p1.NextCursor != p1.Changes[1].Seq {
		t.Fatalf("page 1: %+v", p1)
	}
	p2 := e.changes(t, e.alice, fmt.Sprintf("?limit=2&cursor=%d", p1.NextCursor))
	if len(p2.Changes) != 1 || p2.HasMore || p2.Changes[0].Seq != all.Changes[2].Seq {
		t.Fatalf("page 2: %+v", p2)
	}
	// Nothing new: the cursor stays where it is.
	p3 := e.changes(t, e.alice, fmt.Sprintf("?cursor=%d", p2.NextCursor))
	if len(p3.Changes) != 0 || p3.HasMore || p3.NextCursor != p2.NextCursor {
		t.Fatalf("empty page: %+v", p3)
	}
	// A far-future cursor is an empty page, not an error.
	if far := e.changes(t, e.alice, "?cursor=999999999"); len(far.Changes) != 0 || far.NextCursor != 999999999 {
		t.Fatalf("far cursor: %+v", far)
	}
}

// A row carries the note only in the state its kind names: an upsert while the note is live, a
// tombstone while it is in the trash.
func TestFeedRowsCarryTheNoteOnlyInTheStateTheirKindNames(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	ctx := context.Background()
	// The delete and purge endpoints come later; write what they will write, through the log's only writer.
	if _, err := e.pool.Exec(ctx, `UPDATE notes SET deleted_at = now(), purge_after = now() + interval '30 days', version = 2 WHERE id = $1`, noteA); err != nil {
		t.Fatal(err)
	}
	tx, _ := e.pool.Begin(ctx)
	if _, err := changelog.Append(ctx, tx, e.userID(t, "boss"), noteA, changelog.KindTombstone, 2); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	out := e.changes(t, e.alice, "")
	if len(out.Changes) != 2 {
		t.Fatalf("%+v", out)
	}
	// The first row is the create upsert, but the note is deleted now, so it carries no note.
	if out.Changes[0].Kind != "upsert" || out.Changes[0].Note != nil {
		t.Errorf("an upsert of a deleted note must not carry it: %+v", out.Changes[0])
	}
	if out.Changes[1].Kind != "tombstone" || out.Changes[1].Version != 2 || out.Changes[1].Note == nil {
		t.Errorf("tombstone: %+v", out.Changes[1])
	}
}

func TestChangeFeedRejectsBadInput(t *testing.T) {
	e := newNotesEnv(t)
	for _, q := range []string{"?cursor=-1", "?cursor=abc", "?limit=0", "?limit=201", "?cursor=99999999999999999999"} {
		if r := e.client.Do("GET", "/v1/changes"+q, nil, e.alice...); r.Status != 400 {
			t.Errorf("%s: %d %s", q, r.Status, r.Body)
		}
	}
	if r := e.client.Do("GET", "/v1/changes", nil); r.Status != 401 {
		t.Errorf("no token: %d", r.Status)
	}
}

func (e notesEnv) userID(t *testing.T, username string) string {
	t.Helper()
	var id string
	if err := e.pool.QueryRow(context.Background(), `SELECT id::text FROM users WHERE username = $1`, username).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestFeedNeverExposesAnotherOwnersNoteAndEmbedsTheCurrentNote(t *testing.T) {
	e := newNotesEnv(t)
	ctx := context.Background()
	e.create(t, e.bob, noteB)
	e.create(t, e.alice, noteA)
	alice := e.userID(t, "boss")
	// A row in alice's log that points at bob's note (a bug elsewhere must not leak it), a purged
	// row and a notice row.
	tx, _ := e.pool.Begin(ctx)
	for _, k := range []string{changelog.KindUpsert, changelog.KindPurged, changelog.KindNotice} {
		if _, err := changelog.Append(ctx, tx, alice, noteB, k, 1); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	// Alice's own note moves on after its row was written: the row says version 1, the note is at 2.
	e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "title": "newer"}, e.alice...)

	out := e.changes(t, e.alice, "")
	for _, c := range out.Changes {
		switch {
		case c.NoteID == noteB && c.Note != nil:
			t.Errorf("another owner's note leaked in a %s row: %+v", c.Kind, c)
		case c.NoteID == noteA && c.Version == 1:
			if c.Note == nil || (*c.Note)["title"] != "newer" || (*c.Note)["version"] != float64(2) {
				t.Errorf("the embedded note must be the current one: %+v", c)
			}
		}
	}
	if len(out.Changes) != 5 {
		t.Errorf("expected 5 rows, got %+v", out)
	}
}

// A folder row in the log shows up in the feed with its entity and folder id and no note id; note
// rows carry entity "note". A folder row whose folder is not live (here: never created) carries
// "folder": null and no "note".
func TestFeedCarriesFolderRowsWithoutANoteId(t *testing.T) {
	e := newNotesEnv(t)
	ctx := context.Background()
	e.create(t, e.alice, noteA)
	alice := e.userID(t, "boss")
	const folder = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
	tx, _ := e.pool.Begin(ctx)
	if _, err := changelog.AppendFolder(ctx, tx, alice, folder, changelog.KindUpsert, 3); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	resp := e.client.Do("GET", "/v1/changes", nil, e.alice...)
	if resp.Status != 200 {
		t.Fatalf("changes: %d %s", resp.Status, resp.Body)
	}
	var raw struct {
		Changes []map[string]any `json:"changes"`
	}
	resp.JSON(t, &raw)
	if len(raw.Changes) != 2 {
		t.Fatalf("feed: %s", resp.Body)
	}
	if n := raw.Changes[0]; n["entity"] != "note" || n["note_id"] != noteA || n["folder_id"] != nil {
		t.Errorf("note row: %v", n)
	}
	if f := raw.Changes[1]; f["entity"] != "folder" || f["folder_id"] != folder || f["version"] != float64(3) || f["kind"] != "upsert" {
		t.Errorf("folder row: %v", f)
	} else if _, has := f["note_id"]; has {
		t.Errorf("a folder row must not carry note_id: %v", f)
	} else if v, has := f["folder"]; !has || v != nil {
		t.Errorf("a folder row of a folder that is not live carries folder: null: %v", f)
	} else if _, has := f["note"]; has {
		t.Errorf("a folder row must not carry note: %v", f)
	}
}
