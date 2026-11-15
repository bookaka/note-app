//go:build integration

package httpapi_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"note/api/internal/apitest"
)

const (
	folderA = "f0000000-0000-4000-8000-00000000000a"
	folderB = "f0000000-0000-4000-8000-00000000000b"
	folderC = "f0000000-0000-4000-8000-00000000000c"
)

type folderBody struct {
	Folder struct {
		ID       string  `json:"id"`
		Name     string  `json:"name"`
		ParentID *string `json:"parent_id"`
		Version  int64   `json:"version"`
	} `json:"folder"`
	Superseded bool `json:"superseded"`
}

func (e notesEnv) createFolder(t *testing.T, who []string, body map[string]any, extra ...string) (int, folderBody, errBody) {
	t.Helper()
	resp := e.client.Do("POST", "/v1/folders", body, append(who, extra...)...)
	var fb folderBody
	var eb errBody
	if resp.Status < 300 {
		resp.JSON(t, &fb)
	} else {
		resp.JSON(t, &eb)
	}
	return resp.Status, fb, eb
}

func code(t *testing.T, r apitest.Response) string {
	t.Helper()
	var eb errBody
	r.JSON(t, &eb)
	return eb.Error.Code
}

func TestCreateFolderStatusCodes(t *testing.T) {
	e := newNotesEnv(t)
	st, fb, _ := e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "Work"})
	if st != 201 || fb.Folder.ID != folderA || fb.Folder.Name != "Work" || fb.Folder.Version != 1 || fb.Folder.ParentID != nil {
		t.Fatalf("create: %d %+v", st, fb)
	}
	st, fb, _ = e.createFolder(t, e.alice, map[string]any{"id": folderB, "name": "Child", "parent_id": folderA})
	if st != 201 || fb.Folder.ParentID == nil || *fb.Folder.ParentID != folderA {
		t.Fatalf("create child: %d %+v", st, fb)
	}
	if st, _, eb := e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "again"}); st != 409 || eb.Error.Code != "conflict" {
		t.Errorf("own duplicate: %d %+v", st, eb)
	}
	if st, _, eb := e.createFolder(t, e.bob, map[string]any{"id": folderA, "name": "bob"}); st != 409 || eb.Error.Code != "id_unavailable" {
		t.Errorf("foreign id: %d %+v", st, eb)
	}
	if st, _, eb := e.createFolder(t, e.bob, map[string]any{"id": folderC, "name": "bob", "parent_id": folderA}); st != 409 || eb.Error.Code != "folder_unavailable" {
		t.Errorf("under a stranger's folder: %d %+v", st, eb)
	}
	for name, body := range map[string]map[string]any{
		"empty name":    {"id": folderC, "name": ""},
		"no name":       {"id": folderC},
		"201 chars":     {"id": folderC, "name": strings.Repeat("a", 201)},
		"bad id":        {"id": "nope", "name": "x"},
		"bad parent":    {"id": folderC, "name": "x", "parent_id": "nope"},
		"not an object": nil,
	} {
		var resp apitest.Response
		if body == nil {
			resp = e.client.Do("POST", "/v1/folders", "[1]", e.alice...)
		} else {
			resp = e.client.Do("POST", "/v1/folders", body, e.alice...)
		}
		if resp.Status != 400 || code(t, resp) != "validation_failed" {
			t.Errorf("%s: %d %s", name, resp.Status, resp.Body)
		}
	}
	// 200 characters (not bytes) are accepted.
	if st, _, _ := e.createFolder(t, e.alice, map[string]any{"id": folderC, "name": strings.Repeat("ư", 200)}); st != 201 {
		t.Errorf("200 characters: %d", st)
	}
	if r := e.client.Do("POST", "/v1/folders", map[string]any{"id": folderC, "name": "x"}); r.Status != 401 {
		t.Errorf("no token: %d", r.Status)
	}
}

func TestCreateFolderIdempotencyKey(t *testing.T) {
	e := newNotesEnv(t)
	body := map[string]any{"id": folderA, "name": "once"}
	r1 := e.client.Do("POST", "/v1/folders", body, append(e.alice, "Idempotency-Key", "fk-1")...)
	r2 := e.client.Do("POST", "/v1/folders", body, append(e.alice, "Idempotency-Key", "fk-1")...)
	if r1.Status != 201 || r2.Status != 201 || string(r1.Body) != string(r2.Body) {
		t.Fatalf("replay: %d %s / %d %s", r1.Status, r1.Body, r2.Status, r2.Body)
	}
	r3 := e.client.Do("POST", "/v1/folders", map[string]any{"id": folderA, "name": "other"}, append(e.alice, "Idempotency-Key", "fk-1")...)
	if r3.Status != 422 || code(t, r3) != "idempotency_mismatch" {
		t.Errorf("mismatch: %d %s", r3.Status, r3.Body)
	}
	// A note request with the same key is a different request too.
	r4 := e.client.Do("POST", "/v1/notes", map[string]any{"id": noteA}, append(e.alice, "Idempotency-Key", "fk-1")...)
	if r4.Status != 422 {
		t.Errorf("note with a folder key: %d %s", r4.Status, r4.Body)
	}
	var rows int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM change_log WHERE entity = 'folder'`).Scan(&rows)
	if rows != 1 {
		t.Errorf("change rows: %d", rows)
	}
}

// The id_unavailable answer is the same for another user's id and for a purged one: only the
// request id differs.
func TestFolderIDUnavailableRevealsNothing(t *testing.T) {
	e := newNotesEnv(t)
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "alice"})
	e.createFolder(t, e.bob, map[string]any{"id": folderB, "name": "bob"})
	if _, err := e.pool.Exec(context.Background(), `UPDATE folders SET deleted_at = now(), purge_after = now(), purged_at = now() WHERE id = $1`, folderB); err != nil {
		t.Fatal(err)
	}
	foreign := e.client.Do("POST", "/v1/folders", map[string]any{"id": folderA, "name": "x"}, e.bob...)
	purged := e.client.Do("POST", "/v1/folders", map[string]any{"id": folderB, "name": "x"}, e.bob...)
	strip := func(r apitest.Response) string {
		var m map[string]map[string]any
		r.JSON(t, &m)
		delete(m["error"], "request_id")
		out, _ := json.Marshal(m)
		return string(out)
	}
	if foreign.Status != 409 || purged.Status != 409 || strip(foreign) != strip(purged) || code(t, foreign) != "id_unavailable" {
		t.Errorf("answers differ: %d %s / %d %s", foreign.Status, foreign.Body, purged.Status, purged.Body)
	}
}

func TestListFoldersStatusCodes(t *testing.T) {
	e := newNotesEnv(t)
	for _, id := range []string{folderA, folderB, folderC} {
		e.createFolder(t, e.alice, map[string]any{"id": id, "name": "f"})
	}
	var page struct {
		Items     []struct{ ID string } `json:"items"`
		NextAfter *string               `json:"next_after"`
	}
	r := e.client.Do("GET", "/v1/folders?limit=2", nil, e.alice...)
	r.JSON(t, &page)
	if r.Status != 200 || len(page.Items) != 2 || page.NextAfter == nil {
		t.Fatalf("page 1: %d %s", r.Status, r.Body)
	}
	r = e.client.Do("GET", "/v1/folders?limit=2&after="+*page.NextAfter, nil, e.alice...)
	page.NextAfter = nil
	r.JSON(t, &page)
	if r.Status != 200 || len(page.Items) != 1 || page.Items[0].ID != folderC || page.NextAfter != nil {
		t.Fatalf("page 2: %d %s", r.Status, r.Body)
	}
	r = e.client.Do("GET", "/v1/folders", nil, e.bob...)
	r.JSON(t, &page)
	if r.Status != 200 || len(page.Items) != 0 {
		t.Errorf("bob: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("GET", "/v1/folders?after=!!", nil, e.alice...); r.Status != 400 {
		t.Errorf("bad cursor: %d", r.Status)
	}
	if r := e.client.Do("GET", "/v1/folders?limit=0", nil, e.alice...); r.Status != 400 {
		t.Errorf("limit 0: %d", r.Status)
	}
}

func TestPatchFolderStatusCodes(t *testing.T) {
	e := newNotesEnv(t)
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "top"})
	e.createFolder(t, e.alice, map[string]any{"id": folderB, "name": "child", "parent_id": folderA})
	e.createFolder(t, e.alice, map[string]any{"id": folderC, "name": "other"})

	r := e.client.Do("PATCH", "/v1/folders/"+folderC, map[string]any{"base_version": 1, "name": "renamed"}, e.alice...)
	var fb folderBody
	r.JSON(t, &fb)
	if r.Status != 200 || fb.Folder.Name != "renamed" || fb.Folder.Version != 2 || fb.Superseded {
		t.Fatalf("rename: %d %s", r.Status, r.Body)
	}
	r = e.client.Do("PATCH", "/v1/folders/"+folderC, map[string]any{"base_version": 1, "parent_id": folderA}, e.alice...)
	fb = folderBody{}
	r.JSON(t, &fb)
	if r.Status != 200 || !fb.Superseded || fb.Folder.ParentID == nil || *fb.Folder.ParentID != folderA || fb.Folder.Name != "renamed" {
		t.Fatalf("stale move: %d %s", r.Status, r.Body)
	}
	// parent_id null moves it to the top; an absent parent_id leaves it alone.
	r = e.client.Do("PATCH", "/v1/folders/"+folderC, map[string]any{"base_version": 3, "parent_id": nil}, e.alice...)
	fb = folderBody{}
	r.JSON(t, &fb)
	if r.Status != 200 || fb.Folder.ParentID != nil {
		t.Fatalf("to the top: %d %s", r.Status, r.Body)
	}
	r = e.client.Do("PATCH", "/v1/folders/"+folderB, map[string]any{"base_version": 1, "name": "kept parent"}, e.alice...)
	fb = folderBody{}
	r.JSON(t, &fb)
	if r.Status != 200 || fb.Folder.ParentID == nil || *fb.Folder.ParentID != folderA {
		t.Fatalf("rename keeps the parent: %d %s", r.Status, r.Body)
	}

	if r := e.client.Do("PATCH", "/v1/folders/"+folderA, map[string]any{"base_version": 1, "parent_id": folderB}, e.alice...); r.Status != 409 || code(t, r) != "folder_cycle" {
		t.Errorf("cycle: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("PATCH", "/v1/folders/"+folderA, map[string]any{"name": "x"}, e.alice...); r.Status != 400 {
		t.Errorf("missing base_version: %d", r.Status)
	}
	if r := e.client.Do("PATCH", "/v1/folders/"+folderA, map[string]any{"base_version": 1, "name": ""}, e.alice...); r.Status != 400 {
		t.Errorf("empty name: %d", r.Status)
	}
	if r := e.client.Do("PATCH", "/v1/folders/"+folderA, map[string]any{"base_version": 1, "name": "x"}, e.bob...); r.Status != 404 || code(t, r) != "forbidden_or_missing" {
		t.Errorf("stranger: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("PATCH", "/v1/folders/"+noteB, map[string]any{"base_version": 1, "name": "x"}, e.alice...); r.Status != 404 {
		t.Errorf("missing: %d %s", r.Status, r.Body)
	}
	if _, err := e.pool.Exec(context.Background(), `UPDATE folders SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1`, folderC); err != nil {
		t.Fatal(err)
	}
	if r := e.client.Do("PATCH", "/v1/folders/"+folderA, map[string]any{"base_version": 1, "parent_id": folderC}, e.alice...); r.Status != 409 || code(t, r) != "folder_unavailable" {
		t.Errorf("into a binned folder: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("PATCH", "/v1/folders/"+folderC, map[string]any{"base_version": 1, "name": "x"}, e.alice...); r.Status != 409 || code(t, r) != "folder_unavailable" {
		t.Errorf("a binned folder: %d %s", r.Status, r.Body)
	}
	k := append(e.alice, "Idempotency-Key", "pk-1")
	if r := e.client.Do("PATCH", "/v1/folders/"+folderA, map[string]any{"base_version": 1, "name": "k"}, k...); r.Status != 200 {
		t.Fatalf("keyed patch: %d", r.Status)
	}
	if r := e.client.Do("PATCH", "/v1/folders/"+folderA, map[string]any{"base_version": 1, "name": "other"}, k...); r.Status != 422 {
		t.Errorf("mismatch: %d %s", r.Status, r.Body)
	}
}

// Notes point at folders by id: only the caller's own live folder is accepted, and the old
// folder text is refused.
func TestNoteFolderIDMustBeTheCallersLiveFolder(t *testing.T) {
	e := newNotesEnv(t)
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "alice"})
	e.createFolder(t, e.bob, map[string]any{"id": folderB, "name": "bob"})
	r := e.client.Do("POST", "/v1/notes", map[string]any{"id": noteA, "folder_id": folderA}, e.alice...)
	var nb struct {
		Note map[string]any `json:"note"`
	}
	r.JSON(t, &nb)
	if r.Status != 201 || nb.Note["folder_id"] != folderA || nb.Note["deleted_with"] != nil {
		t.Fatalf("create in own folder: %d %s", r.Status, r.Body)
	}
	if _, has := nb.Note["folder"]; has {
		t.Errorf("the note still answers the folder text: %s", r.Body)
	}
	if r := e.client.Do("POST", "/v1/notes", map[string]any{"id": noteB, "folder_id": folderB}, e.alice...); r.Status != 409 || code(t, r) != "folder_unavailable" {
		t.Errorf("create in another user's folder: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "folder_id": folderB}, e.alice...); r.Status != 409 || code(t, r) != "folder_unavailable" {
		t.Errorf("move into another user's folder: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "folder_id": nil}, e.alice...); r.Status != 200 {
		t.Errorf("move to the top: %d %s", r.Status, r.Body)
	} else {
		r.JSON(t, &nb)
		if nb.Note["folder_id"] != nil {
			t.Errorf("folder_id after a move to the top: %s", r.Body)
		}
	}
	if _, err := e.pool.Exec(context.Background(), `UPDATE folders SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1`, folderA); err != nil {
		t.Fatal(err)
	}
	if r := e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 2, "folder_id": folderA}, e.alice...); r.Status != 409 || code(t, r) != "folder_unavailable" {
		t.Errorf("move into a binned folder: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("POST", "/v1/notes", map[string]any{"id": noteB, "folder_id": "f0000000-0000-4000-8000-0000000000ff"}, e.alice...); r.Status != 409 || code(t, r) != "folder_unavailable" {
		t.Errorf("create in a missing folder: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("POST", "/v1/notes", map[string]any{"id": noteB, "folder": "old text"}, e.alice...); r.Status != 400 {
		t.Errorf("the folder text must be refused: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 2, "folder": "old text"}, e.alice...); r.Status != 400 {
		t.Errorf("the folder text must be refused on patch: %d %s", r.Status, r.Body)
	}
	if r := e.client.Do("POST", "/v1/notes", map[string]any{"id": noteB, "folder_id": "nope"}, e.alice...); r.Status != 400 {
		t.Errorf("malformed folder_id: %d %s", r.Status, r.Body)
	}
	var folderText string
	_ = e.pool.QueryRow(context.Background(), `SELECT folder FROM notes WHERE id = $1`, noteA).Scan(&folderText)
	if folderText != "" {
		t.Errorf("the folder text column must stay empty: %q", folderText)
	}
}

// Folder rows of the feed carry the folder as it is now (null once it is binned); note rows carry
// "note" and no "folder", folder rows "folder" and no "note".
func TestFeedEmbedsTheFolder(t *testing.T) {
	e := newNotesEnv(t)
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "first"})
	e.client.Do("PATCH", "/v1/folders/"+folderA, map[string]any{"base_version": 1, "name": "second"}, e.alice...)
	e.create(t, e.alice, noteA)
	resp := e.client.Do("GET", "/v1/changes", nil, e.alice...)
	var raw struct {
		Changes []map[string]any `json:"changes"`
	}
	resp.JSON(t, &raw)
	if resp.Status != 200 || len(raw.Changes) != 3 {
		t.Fatalf("feed: %d %s", resp.Status, resp.Body)
	}
	for i, c := range raw.Changes[:2] {
		f, ok := c["folder"].(map[string]any)
		if c["entity"] != "folder" || !ok || f["name"] != "second" || f["version"] != float64(2) || c["version"] != float64(i+1) {
			t.Errorf("folder row %d: %v", i, c)
		}
		if _, has := c["note"]; has {
			t.Errorf("a folder row must not carry note: %v", c)
		}
	}
	if n := raw.Changes[2]; n["entity"] != "note" || n["note"] == nil {
		t.Errorf("note row: %v", n)
	} else if _, has := n["folder"]; has {
		t.Errorf("a note row must not carry folder: %v", n)
	}
	// Bob never sees alice's folder rows.
	resp = e.client.Do("GET", "/v1/changes", nil, e.bob...)
	resp.JSON(t, &raw)
	if len(raw.Changes) != 0 {
		t.Errorf("bob's feed: %s", resp.Body)
	}
}

// A recovered copy keeps the deleted note's folder while that folder is live, goes to the top level
// when the folder is binned, and takes a folder_id that came with the edit.
func TestRecoveredCopiesAndFolders(t *testing.T) {
	e := newNotesEnv(t)
	ctx := context.Background()
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "kept"})
	e.createFolder(t, e.alice, map[string]any{"id": folderB, "name": "binned"})
	e.createFolder(t, e.alice, map[string]any{"id": folderC, "name": "target"})
	folderOf := func(id string) string {
		var f *string
		if err := e.pool.QueryRow(ctx, `SELECT folder_id::text FROM notes WHERE id = $1`, id).Scan(&f); err != nil {
			t.Fatal(err)
		}
		if f == nil {
			return ""
		}
		return *f
	}
	recoverNote := func(note string, patch map[string]any) string {
		t.Helper()
		resp := e.client.Do("PATCH", "/v1/notes/"+note, patch, e.alice...)
		var re recoveredErr
		resp.JSON(t, &re)
		if resp.Status != 409 || re.Error.Code != "note_deleted" || re.Error.Recovered == "" {
			t.Fatalf("recover %s: %d %s", note, resp.Status, resp.Body)
		}
		return re.Error.Recovered
	}
	const noteC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
	for id, folder := range map[string]string{noteA: folderA, noteB: folderB, noteC: folderA} {
		if r := e.client.Do("POST", "/v1/notes", map[string]any{"id": id, "folder_id": folder}, e.alice...); r.Status != 201 {
			t.Fatalf("create %s: %d %s", id, r.Status, r.Body)
		}
		e.deleteNote(t, id)
	}
	if _, err := e.pool.Exec(ctx, `UPDATE folders SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1`, folderB); err != nil {
		t.Fatal(err)
	}
	if got := folderOf(recoverNote(noteA, map[string]any{"base_version": 1, "title": "x"})); got != folderA {
		t.Errorf("copy of a note in a live folder is in %q", got)
	}
	if got := folderOf(recoverNote(noteB, map[string]any{"base_version": 1, "title": "x"})); got != "" {
		t.Errorf("copy of a note in a binned folder is in %q, want the top level", got)
	}
	copyC := recoverNote(noteC, map[string]any{"base_version": 1, "folder_id": folderC})
	if got := folderOf(copyC); got != folderC {
		t.Errorf("copy with a folder_id edit is in %q", got)
	}
	// A second edit to the same deleted note moves the same copy to the top level.
	if again := recoverNote(noteC, map[string]any{"base_version": 1, "folder_id": nil}); again != copyC || folderOf(copyC) != "" {
		t.Errorf("second edit: copy %s in %q", again, folderOf(copyC))
	}
}
