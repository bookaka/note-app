//go:build integration

package httpapi_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"strings"
	"sync"
	"testing"

	"note/api/internal/bodysync"
	"note/api/internal/yjs"
	"note/api/internal/yjs/yjstest"
)

const missingNote = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

type docOut struct {
	Snapshot *string  `json:"snapshot"`
	Updates  []string `json:"updates"`
	Head     int64    `json:"head"`
}

func b64(b []byte) string { return base64.StdEncoding.EncodeToString(b) }

func (e notesEnv) push(t *testing.T, who []string, id string, update []byte, ref string) (int, int64, string) {
	t.Helper()
	body := map[string]any{"update": b64(update)}
	if ref != "" {
		body["ref"] = ref
	}
	resp := e.client.Do("POST", "/v1/notes/"+id+"/updates", body, who...)
	if resp.Status == 200 {
		var out struct {
			Head int64 `json:"head"`
		}
		resp.JSON(t, &out)
		return resp.Status, out.Head, ""
	}
	var eb errBody
	resp.JSON(t, &eb)
	return resp.Status, 0, eb.Error.Code
}

func (e notesEnv) doc(t *testing.T, who []string, id string) (int, docOut, string) {
	t.Helper()
	resp := e.client.Do("GET", "/v1/notes/"+id+"/doc", nil, who...)
	var d docOut
	var eb errBody
	if resp.Status == 200 {
		resp.JSON(t, &d)
	} else {
		resp.JSON(t, &eb)
	}
	return resp.Status, d, eb.Error.Code
}

func (e notesEnv) count(t *testing.T, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestBodyIsStoredByteForByteAndReadBackInOrder(t *testing.T) {
	e := newNotesEnv(t)
	if s, _, _ := e.create(t, e.alice, noteA); s != 201 {
		t.Fatalf("create: %d", s)
	}
	updates := yjstest.Updates(t, "concurrent-same-paragraph")
	var heads []int64
	for i, u := range updates {
		s, head, code := e.push(t, e.alice, noteA, u, "ref-"+string(rune('a'+i)))
		if s != 200 {
			t.Fatalf("push %d: %d %s", i, s, code)
		}
		if len(heads) > 0 && head <= heads[len(heads)-1] {
			t.Fatalf("head did not grow: %v then %d", heads, head)
		}
		heads = append(heads, head)
	}

	s, d, _ := e.doc(t, e.alice, noteA)
	if s != 200 {
		t.Fatalf("doc: %d", s)
	}
	if d.Snapshot != nil {
		t.Fatalf("no snapshot expected yet")
	}
	if d.Head != heads[len(heads)-1] || len(d.Updates) != len(updates) {
		t.Fatalf("head %d with %d updates, want %d with %d", d.Head, len(d.Updates), heads[len(heads)-1], len(updates))
	}
	for i, u := range d.Updates {
		if u != b64(updates[i]) {
			t.Errorf("update %d differs from the bytes sent", i)
		}
	}
	// The database holds exactly the bytes sent.
	rows, err := e.pool.Query(context.Background(), `SELECT data, client_ref FROM yjs_updates WHERE note_id = $1 ORDER BY id`, noteA)
	if err != nil {
		t.Fatal(err)
	}
	i := 0
	for rows.Next() {
		var data []byte
		var ref *string
		if err := rows.Scan(&data, &ref); err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(data, updates[i]) || ref == nil || *ref != "ref-"+string(rune('a'+i)) {
			t.Errorf("stored row %d differs", i)
		}
		i++
	}
	rows.Close()

	// The stored updates are a real document: the engine reads the expected text from them.
	engine := yjs.New()
	merged, err := engine.Merge(updates)
	if err != nil {
		t.Fatal(err)
	}
	text, err := engine.PlainText(merged, "content")
	if err != nil {
		t.Fatal(err)
	}
	if strings.ReplaceAll(text, "\n", "") != yjstest.Text(t, "concurrent-same-paragraph") {
		t.Errorf("merged text %q", text)
	}
}

func TestBodyAppendBumpsTheVersionAndTheChangeFeed(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	u := yjstest.Updates(t, "formatted-sample")[0]
	if s, _, code := e.push(t, e.alice, noteA, u, ""); s != 200 {
		t.Fatalf("push: %d %s", s, code)
	}
	resp := e.client.Do("GET", "/v1/changes?cursor=0", nil, e.alice...)
	var feed struct {
		Changes []struct {
			Kind    string `json:"kind"`
			NoteID  string `json:"note_id"`
			Version int64  `json:"version"`
		} `json:"changes"`
	}
	resp.JSON(t, &feed)
	if len(feed.Changes) != 2 || feed.Changes[1].Kind != "upsert" || feed.Changes[1].Version != 2 || feed.Changes[1].NoteID != noteA {
		t.Fatalf("feed after a body append: %+v", feed.Changes)
	}
}

func TestMalformedUpdatesAreRejectedBeforeStoring(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	valid := yjstest.Updates(t, "formatted-sample")[0]
	junk := []byte("this is plain text, not a Yjs update at all")
	cases := map[string][]byte{
		"random bytes":   junk,
		"truncated":      valid[:len(valid)/2],
		"trailing bytes": append(append([]byte{}, valid...), 1, 2, 3),
		"empty":          {},
	}
	for name, u := range cases {
		s, _, code := e.push(t, e.alice, noteA, u, "")
		if s != 400 || code != "validation_failed" {
			t.Errorf("%s: %d %s, want 400 validation_failed", name, s, code)
		}
	}
	resp := e.client.Do("POST", "/v1/notes/"+noteA+"/updates", map[string]any{"update": "not base64!"}, e.alice...)
	if resp.Status != 400 {
		t.Errorf("bad base64: %d", resp.Status)
	}
	resp = e.client.Do("POST", "/v1/notes/"+noteA+"/updates", map[string]any{"update": b64(valid), "ref": strings.Repeat("x", 65)}, e.alice...)
	if resp.Status != 400 {
		t.Errorf("ref too long: %d", resp.Status)
	}
	if n := e.count(t, `SELECT count(*) FROM yjs_updates`); n != 0 {
		t.Fatalf("%d rows stored for rejected updates", n)
	}
	if n := e.count(t, `SELECT version FROM notes WHERE id = $1`, noteA); n != 1 {
		t.Fatalf("version %d after rejected updates, want 1", n)
	}
	if n := e.count(t, `SELECT count(*) FROM change_log`); n != 1 {
		t.Fatalf("%d change rows, want only the create", n)
	}
}

func TestBodyOfAnotherUsersNoteIsDeniedLikeAMissingOne(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	u := yjstest.Updates(t, "formatted-sample")[0]
	e.push(t, e.alice, noteA, u, "")

	for _, id := range []string{noteA, missingNote} {
		s, _, code := e.doc(t, e.bob, id)
		if s != 404 || code != "forbidden_or_missing" {
			t.Errorf("bob reads %s: %d %s", id, s, code)
		}
		s, _, code = e.push(t, e.bob, id, u, "")
		if s != 404 || code != "forbidden_or_missing" {
			t.Errorf("bob pushes to %s: %d %s", id, s, code)
		}
	}
	// A foreign push never reaches the decode check either: malformed bytes give the same answer.
	if s, _, code := e.push(t, e.bob, noteA, []byte{1, 2, 3}, ""); s != 400 && (s != 404 || code != "forbidden_or_missing") {
		t.Errorf("bob pushes junk: %d %s", s, code)
	}
	if n := e.count(t, `SELECT count(*) FROM yjs_updates`); n != 1 {
		t.Fatalf("%d rows, want 1", n)
	}
	if resp := e.client.Do("GET", "/v1/notes/"+noteA+"/doc", nil); resp.Status != 401 {
		t.Errorf("no token: %d", resp.Status)
	}
}

func TestDeletedAndPurgedNotesTakeNoBody(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	e.create(t, e.alice, noteB)
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `UPDATE notes SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1`, noteA); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `UPDATE notes SET deleted_at = now(), purge_after = now(), purged_at = now() WHERE id = $1`, noteB); err != nil {
		t.Fatal(err)
	}
	u := yjstest.Updates(t, "formatted-sample")[0]
	if s, _, code := e.push(t, e.alice, noteA, u, ""); s != 409 || code != "note_deleted" {
		t.Errorf("push to deleted: %d %s", s, code)
	}
	if s, _, code := e.doc(t, e.alice, noteA); s != 409 || code != "note_deleted" {
		t.Errorf("read deleted: %d %s", s, code)
	}
	if s, _, code := e.push(t, e.alice, noteB, u, ""); s != 410 || code != "note_purged" {
		t.Errorf("push to purged: %d %s", s, code)
	}
	if s, _, code := e.doc(t, e.alice, noteB); s != 410 || code != "note_purged" {
		t.Errorf("read purged: %d %s", s, code)
	}
	if n := e.count(t, `SELECT count(*) FROM yjs_updates WHERE note_id = $1`, noteA); n != 0 {
		t.Fatalf("a deleted note got %d update rows", n)
	}
}

func TestSizeLimitsForOneUpdateAndForTheWholeNote(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	big := make([]byte, bodysync.MaxUpdateBytes+1)
	if s, _, code := e.push(t, e.alice, noteA, big, ""); s != 413 || code != "payload_too_large" {
		t.Errorf("update over 4 MiB: %d %s", s, code)
	}
	// A body far over the route limit is cut off by the body limit, with the same code.
	huge := map[string]any{"update": strings.Repeat("A", 9<<20)}
	resp := e.client.Do("POST", "/v1/notes/"+noteA+"/updates", huge, e.alice...)
	var eb errBody
	resp.JSON(t, &eb)
	if resp.Status != 413 || eb.Error.Code != "payload_too_large" {
		t.Errorf("request over the body limit: %d %s", resp.Status, eb.Error.Code)
	}

	// The note's body: a snapshot just under 16 MiB leaves no room for one more update.
	u := yjstest.Updates(t, "formatted-sample")[0]
	snap := make([]byte, bodysync.MaxDocBytes-len(u)+1)
	if _, err := e.pool.Exec(context.Background(),
		`INSERT INTO yjs_snapshots (note_id, data, upto_update_id, bytes) VALUES ($1, $2, 0, $3)`, noteA, snap, len(snap)); err != nil {
		t.Fatal(err)
	}
	if s, _, code := e.push(t, e.alice, noteA, u, ""); s != 413 || code != "payload_too_large" {
		t.Errorf("note over 16 MiB: %d %s", s, code)
	}
	if _, err := e.pool.Exec(context.Background(), `UPDATE yjs_snapshots SET data = $2, bytes = $3 WHERE note_id = $1`, noteA, snap[:len(snap)-1], len(snap)-1); err != nil {
		t.Fatal(err)
	}
	if s, _, code := e.push(t, e.alice, noteA, u, ""); s != 200 {
		t.Errorf("note at exactly 16 MiB: %d %s", s, code)
	}
	if n := e.count(t, `SELECT count(*) FROM yjs_updates`); n != 1 {
		t.Fatalf("%d rows, want 1", n)
	}
}

func TestDocReturnsTheSnapshotPlusOnlyLaterUpdates(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	updates := yjstest.Updates(t, "typing-history")
	var heads []int64
	for _, u := range updates[:10] {
		_, h, _ := e.push(t, e.alice, noteA, u, "")
		heads = append(heads, h)
	}
	// Compact by hand the way the worker will: merge the first six, keep the rest.
	engine := yjs.New()
	snap, err := engine.Merge(updates[:6])
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `INSERT INTO yjs_snapshots (note_id, data, upto_update_id, bytes) VALUES ($1, $2, $3, $4)`, noteA, snap, heads[5], len(snap)); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `DELETE FROM yjs_updates WHERE note_id = $1 AND id <= $2`, noteA, heads[5]); err != nil {
		t.Fatal(err)
	}
	_, d, _ := e.doc(t, e.alice, noteA)
	if d.Snapshot == nil || *d.Snapshot != b64(snap) {
		t.Fatal("snapshot missing or changed")
	}
	if len(d.Updates) != 4 || d.Head != heads[9] {
		t.Fatalf("%d updates, head %d; want 4, head %d", len(d.Updates), d.Head, heads[9])
	}
	for i, u := range d.Updates {
		if u != b64(updates[6+i]) {
			t.Errorf("update %d is not the original", i)
		}
	}
	// Snapshot only, no later update: head is the snapshot's.
	if _, err := e.pool.Exec(ctx, `DELETE FROM yjs_updates WHERE note_id = $1`, noteA); err != nil {
		t.Fatal(err)
	}
	_, d, _ = e.doc(t, e.alice, noteA)
	if len(d.Updates) != 0 || d.Head != heads[5] {
		t.Fatalf("snapshot only: %d updates, head %d", len(d.Updates), d.Head)
	}
	// An empty note.
	e.create(t, e.alice, noteB)
	_, d, _ = e.doc(t, e.alice, noteB)
	if d.Snapshot != nil || len(d.Updates) != 0 || d.Head != 0 {
		t.Fatalf("empty note: %+v", d)
	}
}

func TestDocReadsAreConsistentWhileUpdatesArrive(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	updates := yjstest.Updates(t, "typing-history")[:80]
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for _, u := range updates {
			if s, _, code := e.push(t, e.alice, noteA, u, ""); s != 200 {
				t.Errorf("push: %d %s", s, code)
				return
			}
		}
	}()
	type seen struct {
		head int64
		n    int
	}
	var reads []seen
	for i := 0; i < 40; i++ {
		_, d, _ := e.doc(t, e.alice, noteA)
		for j, u := range d.Updates {
			if u != b64(updates[j]) {
				t.Fatalf("read %d: update %d is not the %d-th sent", i, j, j)
			}
		}
		reads = append(reads, seen{d.Head, len(d.Updates)})
	}
	wg.Wait()
	// Every read is exactly the updates with id <= its head: no gap, nothing half-visible.
	for _, r := range reads {
		if n := e.count(t, `SELECT count(*) FROM yjs_updates WHERE note_id = $1 AND id <= $2`, noteA, r.head); n != r.n {
			t.Fatalf("a read with head %d had %d updates, the log has %d up to it", r.head, r.n, n)
		}
	}
}

func TestListenersRunAfterCommitWithTheStoredBytes(t *testing.T) {
	e := newNotesEnv(t)
	e.create(t, e.alice, noteA)
	type call struct {
		a        bodysync.Appended
		visible  int
		listener int
	}
	var mu sync.Mutex
	var calls []call
	e.body.OnAppend(func(a bodysync.Appended) {
		// Another connection sees the row: the transaction has committed.
		var n int
		_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM yjs_updates WHERE id = $1`, a.Head).Scan(&n)
		mu.Lock()
		calls = append(calls, call{a: a, visible: n})
		mu.Unlock()
	})
	u := yjstest.Updates(t, "formatted-sample")[0]
	e.push(t, e.alice, noteA, []byte{9, 9, 9}, "")   // rejected: no call
	e.push(t, e.bob, noteA, u, "")                   // denied: no call
	_, head, _ := e.push(t, e.alice, noteA, u, "r1") // stored
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 1 {
		t.Fatalf("%d listener calls, want 1", len(calls))
	}
	c := calls[0]
	if c.visible != 1 || c.a.Head != head || !bytes.Equal(c.a.Data, u) || c.a.NoteID != noteA || c.a.Version != 2 || c.a.Origin != "" {
		t.Fatalf("listener got note %s head %d version %d origin %q, %d bytes (same: %v), visible %d", c.a.NoteID, c.a.Head, c.a.Version, c.a.Origin, len(c.a.Data), bytes.Equal(c.a.Data, u), c.visible)
	}
}
