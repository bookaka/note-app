//go:build integration

package httpapi_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"note/api/internal/apitest"
)

type folderState struct {
	Folder struct {
		ID          string     `json:"id"`
		Name        string     `json:"name"`
		ParentID    *string    `json:"parent_id"`
		Version     int64      `json:"version"`
		DeletedAt   *time.Time `json:"deleted_at"`
		PurgeAfter  *time.Time `json:"purge_after"`
		DeletedWith *string    `json:"deleted_with"`
	} `json:"folder"`
}

func (e notesEnv) folderCall(t *testing.T, method, path string, who []string) (int, folderState, string, apitest.Response) {
	t.Helper()
	resp := e.client.Do(method, path, nil, who...)
	var fs folderState
	var eb errBody
	switch {
	case resp.Status == 200:
		resp.JSON(t, &fs)
	case resp.Status >= 400:
		resp.JSON(t, &eb)
	}
	return resp.Status, fs, eb.Error.Code, resp
}

func (e notesEnv) rawFeed(t *testing.T, who []string) []map[string]any {
	t.Helper()
	resp := e.client.Do("GET", "/v1/changes?cursor=0&limit=200", nil, who...)
	var out struct {
		Changes []map[string]any `json:"changes"`
	}
	resp.JSON(t, &out)
	return out.Changes
}

func (e notesEnv) changeRows(t *testing.T, entity, id string) []string {
	t.Helper()
	col := "note_id"
	if entity == "folder" {
		col = "folder_id"
	}
	rows, err := e.pool.Query(context.Background(),
		`SELECT kind FROM change_log WHERE entity = $1 AND `+col+` = $2::uuid ORDER BY seq`, entity, id)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var kinds []string
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			t.Fatal(err)
		}
		kinds = append(kinds, k)
	}
	return kinds
}

func TestFolderSoftDeleteThenRestoreWithinThirtyDays(t *testing.T) {
	e := newNotesEnv(t)
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "Work"})

	if st, _, c, _ := e.folderCall(t, "DELETE", "/v1/folders/"+folderA, e.bob); st != 404 || c != "forbidden_or_missing" {
		t.Errorf("stranger delete: %d %s", st, c)
	}
	st, fs, _, _ := e.folderCall(t, "DELETE", "/v1/folders/"+folderA+"?deleted_with="+folderA, e.alice)
	if st != 200 || fs.Folder.DeletedAt == nil || fs.Folder.PurgeAfter == nil || fs.Folder.DeletedWith == nil || *fs.Folder.DeletedWith != folderA || fs.Folder.Version != 2 {
		t.Fatalf("delete: %d %+v", st, fs)
	}
	if d := fs.Folder.PurgeAfter.Sub(*fs.Folder.DeletedAt); d < 30*24*time.Hour-time.Minute || d > 30*24*time.Hour+time.Minute {
		t.Errorf("restore window %v", d)
	}
	// Deleting again changes nothing.
	if st, again, _, _ := e.folderCall(t, "DELETE", "/v1/folders/"+folderA, e.alice); st != 200 || again.Folder.Version != 2 {
		t.Errorf("delete again: %d %+v", st, again)
	}
	var list struct {
		Items []struct{ ID string } `json:"items"`
	}
	e.client.Do("GET", "/v1/folders", nil, e.alice...).JSON(t, &list)
	if len(list.Items) != 0 {
		t.Errorf("a binned folder is listed: %+v", list)
	}
	if st, _, c, _ := e.folderCall(t, "POST", "/v1/folders/"+folderA+"/restore", e.bob); st != 404 || c != "forbidden_or_missing" {
		t.Errorf("stranger restore: %d %s", st, c)
	}
	st, fs, _, _ = e.folderCall(t, "POST", "/v1/folders/"+folderA+"/restore", e.alice)
	if st != 200 || fs.Folder.DeletedAt != nil || fs.Folder.PurgeAfter != nil || fs.Folder.DeletedWith != nil || fs.Folder.Version != 3 {
		t.Fatalf("restore: %d %+v", st, fs)
	}
	e.client.Do("GET", "/v1/folders", nil, e.alice...).JSON(t, &list)
	if len(list.Items) != 1 {
		t.Errorf("restored folder not listed: %+v", list)
	}
	if got := strings.Join(e.changeRows(t, "folder", folderA), ","); got != "upsert,tombstone,upsert" {
		t.Errorf("change rows: %s", got)
	}
}

func TestFolderRestoreAfterThirtyDaysIs410(t *testing.T) {
	e := newNotesEnv(t)
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "Work"})
	e.folderCall(t, "DELETE", "/v1/folders/"+folderA, e.alice)
	if _, err := e.pool.Exec(context.Background(), `UPDATE folders SET purge_after = now() - interval '1 second' WHERE id = $1`, folderA); err != nil {
		t.Fatal(err)
	}
	if st, _, c, _ := e.folderCall(t, "POST", "/v1/folders/"+folderA+"/restore", e.alice); st != 410 || c != "folder_purged" {
		t.Errorf("restore after the window: %d %s", st, c)
	}
}

// Restoring a folder whose parent is binned (or gone) puts it at the top level.
func TestFolderRestoreUnderABinnedParentMovesItToTheTop(t *testing.T) {
	e := newNotesEnv(t)
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "Parent"})
	e.createFolder(t, e.alice, map[string]any{"id": folderB, "name": "Child", "parent_id": folderA})
	e.folderCall(t, "DELETE", "/v1/folders/"+folderB+"?deleted_with="+folderA, e.alice)
	e.folderCall(t, "DELETE", "/v1/folders/"+folderA+"?deleted_with="+folderA, e.alice)
	st, fs, _, _ := e.folderCall(t, "POST", "/v1/folders/"+folderB+"/restore", e.alice)
	if st != 200 || fs.Folder.ParentID != nil || fs.Folder.DeletedAt != nil {
		t.Fatalf("restore child: %d %+v", st, fs)
	}
	// With a live parent the folder goes back under it.
	e.createFolder(t, e.alice, map[string]any{"id": folderC, "name": "Kept", "parent_id": folderB})
	e.folderCall(t, "DELETE", "/v1/folders/"+folderC, e.alice)
	if st, fs, _, _ := e.folderCall(t, "POST", "/v1/folders/"+folderC+"/restore", e.alice); st != 200 || fs.Folder.ParentID == nil || *fs.Folder.ParentID != folderB {
		t.Errorf("restore under a live parent: %d %+v", st, fs)
	}
}

// Restoring a note whose folder is binned puts it at the top level.
func TestNoteRestoreIntoABinnedFolderMovesItToTheTop(t *testing.T) {
	e := newNotesEnv(t)
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "Work"})
	e.client.Do("POST", "/v1/notes", map[string]any{"id": noteA, "title": "in A", "folder_id": folderA}, e.alice...)
	e.client.Do("POST", "/v1/notes", map[string]any{"id": noteB, "title": "in A too", "folder_id": folderA}, e.alice...)
	e.call(t, "DELETE", "/v1/notes/"+noteA+"?deleted_with="+folderA, e.alice)
	e.call(t, "DELETE", "/v1/notes/"+noteB, e.alice)
	// noteB comes back while the folder is live: it stays in the folder.
	resp := e.client.Do("POST", "/v1/notes/"+noteB+"/restore", nil, e.alice...)
	var nb noteBody
	resp.JSON(t, &nb)
	if resp.Status != 200 || nb.Note.FolderID == nil || *nb.Note.FolderID != folderA {
		t.Errorf("restore into a live folder: %d %s", resp.Status, resp.Body)
	}
	e.folderCall(t, "DELETE", "/v1/folders/"+folderA+"?deleted_with="+folderA, e.alice)
	resp = e.client.Do("POST", "/v1/notes/"+noteA+"/restore", nil, e.alice...)
	var raw struct {
		Note map[string]any `json:"note"`
	}
	resp.JSON(t, &raw)
	if resp.Status != 200 || raw.Note["folder_id"] != nil || raw.Note["deleted_with"] != nil || raw.Note["deleted_at"] != nil {
		t.Errorf("restore into a binned folder: %d %s", resp.Status, resp.Body)
	}
}

// Delete now purges the folder at once; rows still pointing at it (a live subfolder, a live note,
// a note binned on its own) move to the top level with one change row each.
func TestFolderDeleteNowPurgesAndMovesSurvivorsToTheTop(t *testing.T) {
	e := newNotesEnv(t)
	ctx := context.Background()
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "Secret name"})
	e.createFolder(t, e.alice, map[string]any{"id": folderB, "name": "Live child", "parent_id": folderA})
	e.client.Do("POST", "/v1/notes", map[string]any{"id": noteA, "title": "live", "folder_id": folderA}, e.alice...)
	e.client.Do("POST", "/v1/notes", map[string]any{"id": noteB, "title": "binned", "folder_id": folderA}, e.alice...)
	e.call(t, "DELETE", "/v1/notes/"+noteB, e.alice)
	// A stored answer for the folder (its create) is removed with it.
	e.client.Do("PATCH", "/v1/folders/"+folderA, map[string]any{"base_version": 1, "name": "Secret name 2"}, append(e.alice, "Idempotency-Key", "fold-patch")...)

	if st, _, c, _ := e.folderCall(t, "DELETE", "/v1/folders/"+folderA+"/permanent", e.bob); st != 404 || c != "forbidden_or_missing" {
		t.Errorf("stranger delete now: %d %s", st, c)
	}
	before := map[string]int{
		"B": len(e.changeRows(t, "folder", folderB)), "nA": len(e.changeRows(t, "note", noteA)), "nB": len(e.changeRows(t, "note", noteB)),
	}
	resp := e.client.Do("DELETE", "/v1/folders/"+folderA+"/permanent", nil, e.alice...)
	if resp.Status != 204 {
		t.Fatalf("delete now: %d %s", resp.Status, resp.Body)
	}
	var name string
	var purged bool
	_ = e.pool.QueryRow(ctx, `SELECT name, purged_at IS NOT NULL FROM folders WHERE id = $1`, folderA).Scan(&name, &purged)
	if !purged || name != "" {
		t.Errorf("purged folder keeps name %q (purged %v)", name, purged)
	}
	if n := e.count(t, `SELECT count(*) FROM idempotency_keys WHERE note_id = $1 AND status <> 204`, folderA); n != 0 {
		t.Errorf("%d stored folder answers left", n)
	}
	if n := e.count(t, `SELECT count(*) FROM folders WHERE parent_id = $1`, folderA) + e.count(t, `SELECT count(*) FROM notes WHERE folder_id = $1`, folderA); n != 0 {
		t.Errorf("%d rows still point at the purged folder", n)
	}
	var noteBDeleted bool
	_ = e.pool.QueryRow(ctx, `SELECT deleted_at IS NOT NULL FROM notes WHERE id = $1`, noteB).Scan(&noteBDeleted)
	if !noteBDeleted {
		t.Error("the binned note came back")
	}
	for label, got := range map[string][]string{"B": e.changeRows(t, "folder", folderB), "nA": e.changeRows(t, "note", noteA), "nB": e.changeRows(t, "note", noteB)} {
		if len(got) != before[label]+1 {
			t.Errorf("%s: change rows %v (had %d)", label, got, before[label])
		}
	}
	if got := e.changeRows(t, "note", noteB); got[len(got)-1] != "tombstone" {
		t.Errorf("binned note moved with kind %v", got)
	}
	if got := e.changeRows(t, "folder", folderA); got[len(got)-1] != "purged" {
		t.Errorf("folder rows %v", got)
	}
	if st, _, c, _ := e.folderCall(t, "POST", "/v1/folders/"+folderA+"/restore", e.alice); st != 410 || c != "folder_purged" {
		t.Errorf("restore after delete now: %d %s", st, c)
	}
	if st, _, c, _ := e.folderCall(t, "DELETE", "/v1/folders/"+folderA, e.alice); st != 410 || c != "folder_purged" {
		t.Errorf("delete after delete now: %d %s", st, c)
	}
	if st, _, eb := e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "again"}); st != 409 || eb.Error.Code != "id_unavailable" {
		t.Errorf("reuse of a purged id: %d %+v", st, eb)
	}
	var audit map[string]string
	lines := strings.Split(strings.TrimSpace(e.auditOut.String()), "\n")
	_ = json.Unmarshal([]byte(lines[len(lines)-1]), &audit)
	if audit["audit_event"] != "folder_deleted_now" || audit["folder_id"] != folderA {
		t.Errorf("audit: %q", lines)
	}
}

func TestPurgeJobPurgesFolders(t *testing.T) {
	e := newNotesEnv(t)
	ctx := context.Background()
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "due"})
	e.createFolder(t, e.alice, map[string]any{"id": folderB, "name": "restored"})
	e.createFolder(t, e.alice, map[string]any{"id": folderC, "name": "live", "parent_id": folderA})
	e.client.Do("POST", "/v1/notes", map[string]any{"id": noteA, "title": "with the branch", "folder_id": folderA}, e.alice...)
	e.call(t, "DELETE", "/v1/notes/"+noteA+"?deleted_with="+folderA, e.alice)
	e.folderCall(t, "DELETE", "/v1/folders/"+folderA+"?deleted_with="+folderA, e.alice)
	e.folderCall(t, "DELETE", "/v1/folders/"+folderB, e.alice)
	e.folderCall(t, "POST", "/v1/folders/"+folderB+"/restore", e.alice)
	var deletedAt time.Time
	_ = e.pool.QueryRow(ctx, `SELECT deleted_at FROM folders WHERE id = $1`, folderA).Scan(&deletedAt)

	if n, err := e.life.PurgeDue(ctx, deletedAt.Add(29*24*time.Hour)); err != nil || n != 0 {
		t.Fatalf("day 29: purged %d (err %v)", n, err)
	}
	n, err := e.life.PurgeDue(ctx, deletedAt.Add(31*24*time.Hour))
	if err != nil || n != 2 { // the note of the branch, then the folder
		t.Fatalf("day 31: purged %d (err %v), want 2", n, err)
	}
	for id, want := range map[string]bool{folderA: true, folderB: false, folderC: false} {
		var purged bool
		_ = e.pool.QueryRow(ctx, `SELECT purged_at IS NOT NULL FROM folders WHERE id = $1`, id).Scan(&purged)
		if purged != want {
			t.Errorf("%s purged=%v, want %v", id, purged, want)
		}
	}
	var parent *string
	_ = e.pool.QueryRow(ctx, `SELECT parent_id::text FROM folders WHERE id = $1`, folderC).Scan(&parent)
	if parent != nil {
		t.Errorf("live subfolder still under the purged folder")
	}
	// The note purged with its branch gets no "moved" row: its last row is "purged".
	if got := e.changeRows(t, "note", noteA); got[len(got)-1] != "purged" {
		t.Errorf("note rows %v", got)
	}
	lines := strings.Split(strings.TrimSpace(e.auditOut.String()), "\n")
	if len(lines) != 2 || !strings.Contains(lines[0], `"notes_purged"`) || !strings.Contains(lines[1], `"folders_purged"`) || !strings.Contains(lines[1], folderA) {
		t.Errorf("audit: %q", lines)
	}
	if n, _ := e.life.PurgeDue(ctx, deletedAt.Add(60*24*time.Hour)); n != 0 {
		t.Errorf("second run purged %d", n)
	}
}

// deleted_with is stored and shown in the feed: a tombstone row carries the binned note or folder.
func TestDeletedWithRoundTripsInTheFeed(t *testing.T) {
	e := newNotesEnv(t)
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "Top"})
	e.createFolder(t, e.alice, map[string]any{"id": folderB, "name": "Sub", "parent_id": folderA})
	e.client.Do("POST", "/v1/notes", map[string]any{"id": noteA, "title": "inside", "folder_id": folderB}, e.alice...)
	if st, ns, _ := e.call(t, "DELETE", "/v1/notes/"+noteA+"?deleted_with="+folderA, e.alice); st != 200 || ns.Note.DeletedAt == nil {
		t.Fatalf("note delete: %d", st)
	}
	e.folderCall(t, "DELETE", "/v1/folders/"+folderB+"?deleted_with="+folderA, e.alice)
	e.folderCall(t, "DELETE", "/v1/folders/"+folderA+"?deleted_with="+folderA, e.alice)

	tomb := 0
	for _, c := range e.rawFeed(t, e.alice) {
		if c["kind"] != "tombstone" {
			continue
		}
		tomb++
		item, _ := c["folder"].(map[string]any)
		if c["entity"] == "note" {
			item, _ = c["note"].(map[string]any)
		}
		if item == nil || item["deleted_with"] != folderA || item["deleted_at"] == nil || item["purge_after"] == nil {
			t.Errorf("tombstone row without the binned item: %v", c)
		}
	}
	if tomb != 3 {
		t.Errorf("%d tombstone rows, want 3", tomb)
	}
	// After a restore the old tombstone row no longer carries the item (it is live again).
	e.folderCall(t, "POST", "/v1/folders/"+folderA+"/restore", e.alice)
	for _, c := range e.rawFeed(t, e.alice) {
		if c["kind"] == "tombstone" && c["folder_id"] == folderA && c["folder"] != nil {
			t.Errorf("a stale tombstone carries the live folder: %v", c)
		}
	}
}

func TestDeletedWithMustBeTheCallersFolder(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	e.createFolder(t, e.alice, map[string]any{"id": folderA, "name": "alice"})
	e.createFolder(t, e.bob, map[string]any{"id": folderB, "name": "bob"})
	for name, q := range map[string]string{
		"bob's folder": folderB,
		"no folder":    folderC,
		"not a uuid":   "nope",
		"empty":        "",
		"a note id":    noteA,
	} {
		if st, _, c := e.call(t, "DELETE", "/v1/notes/"+noteA+"?deleted_with="+q, e.alice); st != 400 || c != "validation_failed" {
			t.Errorf("note, %s: %d %s", name, st, c)
		}
		if st, _, c, _ := e.folderCall(t, "DELETE", "/v1/folders/"+folderA+"?deleted_with="+q, e.alice); st != 400 || c != "validation_failed" {
			t.Errorf("folder, %s: %d %s", name, st, c)
		}
	}
	// A binned folder of the caller is fine (the top folder is often binned first).
	e.folderCall(t, "DELETE", "/v1/folders/"+folderA, e.alice)
	if st, _, _ := e.call(t, "DELETE", "/v1/notes/"+noteA+"?deleted_with="+folderA, e.alice); st != 200 {
		t.Errorf("deleted_with a binned folder: %d", st)
	}
}
