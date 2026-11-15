//go:build integration

package folders

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/permission"
	"note/api/internal/testdb"
)

const (
	fA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	fB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
	fC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
	fD = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
	fE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
)

type env struct {
	pool       *pgxpool.Pool
	svc        *Service
	alice, bob permission.Scope
}

func newEnv(t *testing.T) env {
	t.Helper()
	pool := testdb.New(t)
	e := env{pool: pool, svc: New(pool, permission.New())}
	for email, dst := range map[string]*permission.Scope{"alice@example.test": &e.alice, "bob@example.test": &e.bob} {
		var id string
		if err := pool.QueryRow(context.Background(), `INSERT INTO users (email) VALUES ($1) RETURNING id::text`, email).Scan(&id); err != nil {
			t.Fatal(err)
		}
		s, err := permission.ScopeFor(id)
		if err != nil {
			t.Fatal(err)
		}
		*dst = s
	}
	return e
}

func str(s string) *string { return &s }

func (e env) mustCreate(t *testing.T, who permission.Scope, id, name string, parent *string) Folder {
	t.Helper()
	r, err := e.svc.Create(context.Background(), who, "", CreateInput{ID: id, Name: name, ParentID: parent})
	if err != nil {
		t.Fatalf("create %s: %v", id, err)
	}
	return r.Result.Folder
}

// folderRows returns the (kind, version) of every folder change row for id, in order.
func (e env) folderRows(t *testing.T, id string) []string {
	t.Helper()
	rows, err := e.pool.Query(context.Background(),
		`SELECT kind || ':' || note_version FROM change_log WHERE entity = 'folder' AND folder_id = $1::uuid ORDER BY seq`, id)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			t.Fatal(err)
		}
		out = append(out, s)
	}
	return out
}

func (e env) parentOf(t *testing.T, id string) string {
	t.Helper()
	var p *string
	if err := e.pool.QueryRow(context.Background(), `SELECT parent_id::text FROM folders WHERE id = $1::uuid`, id).Scan(&p); err != nil {
		t.Fatal(err)
	}
	if p == nil {
		return ""
	}
	return *p
}

// hasCycle walks every folder's parent chain; a chain longer than the number of folders loops.
func (e env) hasCycle(t *testing.T) bool {
	t.Helper()
	var looping bool
	if err := e.pool.QueryRow(context.Background(),
		`WITH RECURSIVE walk(start, id, depth) AS (
		   SELECT id, parent_id, 1 FROM folders WHERE parent_id IS NOT NULL
		   UNION ALL
		   SELECT w.start, f.parent_id, w.depth + 1 FROM walk w JOIN folders f ON f.id = w.id
		   WHERE f.parent_id IS NOT NULL AND w.depth <= (SELECT count(*) FROM folders))
		 SELECT EXISTS (SELECT 1 FROM walk WHERE id = start)`).Scan(&looping); err != nil {
		t.Fatal(err)
	}
	return looping
}

func TestCreateWithClientID(t *testing.T) {
	e := newEnv(t)
	r, err := e.svc.Create(context.Background(), e.alice, "", CreateInput{ID: strings.ToUpper(fA), Name: "Work"})
	if err != nil {
		t.Fatal(err)
	}
	f := r.Result.Folder
	if r.Status != http.StatusCreated || r.Replay || f.ID != fA || f.Name != "Work" || f.ParentID != nil || f.Version != 1 ||
		f.DeletedAt != nil || f.PurgeAfter != nil || f.DeletedWith != nil || r.Result.Superseded {
		t.Fatalf("create: %+v", r)
	}
	if f.CreatedAt.Location() != time.UTC || f.UpdatedAt.Location() != time.UTC {
		t.Errorf("times must be UTC: %v %v", f.CreatedAt, f.UpdatedAt)
	}
	child := e.mustCreate(t, e.alice, fB, "Child", str(fA))
	if child.ParentID == nil || *child.ParentID != fA {
		t.Errorf("child parent: %+v", child)
	}
	var owner string
	if err := e.pool.QueryRow(context.Background(), `SELECT owner_id::text FROM folders WHERE id = $1`, fA).Scan(&owner); err != nil || owner != e.alice.Actor() {
		t.Errorf("owner %q %v", owner, err)
	}
}

// An id that another user (or a purge) already took answers id_unavailable, the same as any id
// that cannot be used; the caller's own live id is a plain conflict.
func TestCreateIDOwnedByAnotherUserIsUnavailable(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.mustCreate(t, e.alice, fA, "Alice's", nil)
	_, err := e.svc.Create(ctx, e.bob, "", CreateInput{ID: fA, Name: "Bob's"})
	if !errors.Is(err, ErrIDUnavailable) {
		t.Fatalf("foreign id: %v", err)
	}
	_, err = e.svc.Create(ctx, e.alice, "", CreateInput{ID: fA, Name: "again"})
	if !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("own duplicate: %v", err)
	}
	e.mustCreate(t, e.alice, fB, "to purge", nil)
	if _, err := e.pool.Exec(ctx, `UPDATE folders SET deleted_at = now(), purge_after = now(), purged_at = now() WHERE id = $1`, fB); err != nil {
		t.Fatal(err)
	}
	_, err = e.svc.Create(ctx, e.alice, "", CreateInput{ID: fB, Name: "reuse"})
	if !errors.Is(err, ErrIDUnavailable) {
		t.Fatalf("purged id: %v", err)
	}
	var bobRows int
	_ = e.pool.QueryRow(ctx, `SELECT count(*) FROM change_log WHERE audience_user_id = $1`, e.bob.Actor()).Scan(&bobRows)
	if bobRows != 0 {
		t.Errorf("a refused create wrote %d change rows", bobRows)
	}
}

func TestPatchLastWriteWinsWithSuperseded(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.mustCreate(t, e.alice, fA, "one", nil)
	r, err := e.svc.Patch(ctx, e.alice, fA, "", PatchInput{BaseVersion: 1, Name: str("two")})
	if err != nil || r.Status != http.StatusOK || r.Result.Superseded || r.Result.Folder.Version != 2 || r.Result.Folder.Name != "two" {
		t.Fatalf("first patch: %+v %v", r, err)
	}
	// A second device still on version 1: applied, and told it was superseded.
	r, err = e.svc.Patch(ctx, e.alice, fA, "", PatchInput{BaseVersion: 1, Name: str("three")})
	if err != nil || !r.Result.Superseded || r.Result.Folder.Version != 3 || r.Result.Folder.Name != "three" {
		t.Fatalf("stale patch: %+v %v", r, err)
	}
	if !r.Result.Folder.UpdatedAt.After(r.Result.Folder.CreatedAt) && !r.Result.Folder.UpdatedAt.Equal(r.Result.Folder.CreatedAt) {
		t.Errorf("updated_at: %+v", r.Result.Folder)
	}
	// Move under a parent, then back to the top.
	e.mustCreate(t, e.alice, fB, "parent", nil)
	r, err = e.svc.Patch(ctx, e.alice, fA, "", PatchInput{BaseVersion: 3, ParentID: str(fB)})
	if err != nil || r.Result.Folder.ParentID == nil || *r.Result.Folder.ParentID != fB || r.Result.Folder.Name != "three" {
		t.Fatalf("move: %+v %v", r, err)
	}
	r, err = e.svc.Patch(ctx, e.alice, fA, "", PatchInput{BaseVersion: 4, ClearParent: true})
	if err != nil || r.Result.Folder.ParentID != nil || r.Result.Folder.Version != 5 {
		t.Fatalf("to the top: %+v %v", r, err)
	}
	if _, err := e.svc.Patch(ctx, e.alice, fA, "", PatchInput{BaseVersion: 5, ParentID: str(fB), ClearParent: true}); !errors.Is(err, ErrInvalid) {
		t.Errorf("parent and clear together: %v", err)
	}
	if _, err := e.svc.Patch(ctx, e.alice, fA, "", PatchInput{BaseVersion: -1}); !errors.Is(err, ErrInvalid) {
		t.Errorf("negative base_version: %v", err)
	}
}

func TestStrangerCannotPatchAndCannotTellTheFolderExists(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.mustCreate(t, e.alice, fA, "mine", nil)
	_, err1 := e.svc.Patch(ctx, e.bob, fA, "", PatchInput{BaseVersion: 1, Name: str("hijack")})
	_, err2 := e.svc.Patch(ctx, e.bob, fE, "", PatchInput{BaseVersion: 1, Name: str("hijack")})
	_, err3 := e.svc.Patch(ctx, e.bob, "not-a-uuid", "", PatchInput{BaseVersion: 1, Name: str("hijack")})
	for i, err := range []error{err1, err2, err3} {
		if err != permission.ErrForbiddenOrMissing {
			t.Errorf("case %d: %v", i, err)
		}
	}
	var name string
	_ = e.pool.QueryRow(ctx, `SELECT name FROM folders WHERE id = $1`, fA).Scan(&name)
	if name != "mine" {
		t.Errorf("the folder changed: %q", name)
	}
	// Bob cannot move his folder under alice's either: that answer is folder_unavailable, the same
	// as for a missing or binned parent.
	e.mustCreate(t, e.bob, fB, "bob's", nil)
	if _, err := e.svc.Patch(ctx, e.bob, fB, "", PatchInput{BaseVersion: 1, ParentID: str(fA)}); err != ErrUnavailable {
		t.Errorf("move under a stranger's folder: %v", err)
	}
}

func TestMoveIntoOwnSubfolderRefused(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.mustCreate(t, e.alice, fA, "top", nil)
	e.mustCreate(t, e.alice, fB, "mid", str(fA))
	e.mustCreate(t, e.alice, fC, "low", str(fB))
	for name, target := range map[string]string{"under itself": fA, "under its child": fB, "under its grandchild": fC} {
		_, err := e.svc.Patch(ctx, e.alice, fA, "", PatchInput{BaseVersion: 1, ParentID: str(target)})
		if !errors.Is(err, ErrCycle) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if got := e.folderRows(t, fA); len(got) != 1 {
		t.Errorf("a refused move wrote change rows: %v", got)
	}
	if e.parentOf(t, fA) != "" {
		t.Error("the refused move changed the parent")
	}
	// Moving the grandchild to the top and then the old top under it is fine.
	if _, err := e.svc.Patch(ctx, e.alice, fC, "", PatchInput{BaseVersion: 1, ClearParent: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Patch(ctx, e.alice, fA, "", PatchInput{BaseVersion: 1, ParentID: str(fC)}); err != nil {
		t.Fatalf("a move that makes no cycle: %v", err)
	}
	if e.hasCycle(t) {
		t.Fatal("cycle in the tree")
	}
}

// Two devices move A under B and B under A at the same moment: exactly one wins, the other gets
// folder_cycle, and the tree has no cycle.
func TestConcurrentCrossMovesNoCycle(t *testing.T) {
	for round := 0; round < 5; round++ {
		e := newEnv(t)
		e.mustCreate(t, e.alice, fA, "A", nil)
		e.mustCreate(t, e.alice, fB, "B", nil)
		errs := make([]error, 2)
		var wg sync.WaitGroup
		start := make(chan struct{})
		for i, mv := range [][2]string{{fA, fB}, {fB, fA}} {
			wg.Add(1)
			go func(i int, child, parent string) {
				defer wg.Done()
				<-start
				_, errs[i] = e.svc.Patch(context.Background(), e.alice, child, "", PatchInput{BaseVersion: 1, ParentID: str(parent)})
			}(i, mv[0], mv[1])
		}
		close(start)
		wg.Wait()
		ok, cycle := 0, 0
		for _, err := range errs {
			switch {
			case err == nil:
				ok++
			case errors.Is(err, ErrCycle):
				cycle++
			default:
				t.Fatalf("unexpected error: %v", err)
			}
		}
		if ok != 1 || cycle != 1 {
			t.Fatalf("round %d: %d succeeded, %d refused (%v)", round, ok, cycle, errs)
		}
		if e.hasCycle(t) {
			t.Fatalf("round %d: cycle in the tree", round)
		}
	}
}

// Two moves whose rows do not overlap (A under D while C goes under B, with B under A and D under
// C) would close a four-folder loop if both checked before either committed. The per-owner lock
// makes the second wait: the hook below holds the first move after its check until the second has
// had time to reach its own check. Without the lock both pass the check and the tree loops.
func TestConcurrentChainMovesNoCycle(t *testing.T) {
	e := newEnv(t)
	e.mustCreate(t, e.alice, fA, "A", nil)
	e.mustCreate(t, e.alice, fB, "B", str(fA))
	e.mustCreate(t, e.alice, fC, "C", nil)
	e.mustCreate(t, e.alice, fD, "D", str(fC))
	var mu sync.Mutex
	arrived := 0
	both := make(chan struct{})
	e.svc.afterCycleCheck = func() {
		mu.Lock()
		arrived++
		if arrived == 2 {
			close(both)
		}
		mu.Unlock()
		select {
		case <-both:
		case <-time.After(700 * time.Millisecond):
		}
	}
	errs := make([]error, 2)
	var wg sync.WaitGroup
	for i, mv := range [][2]string{{fA, fD}, {fC, fB}} {
		wg.Add(1)
		go func(i int, child, parent string) {
			defer wg.Done()
			_, errs[i] = e.svc.Patch(context.Background(), e.alice, child, "", PatchInput{BaseVersion: 1, ParentID: str(parent)})
		}(i, mv[0], mv[1])
	}
	wg.Wait()
	ok, cycle := 0, 0
	for _, err := range errs {
		switch {
		case err == nil:
			ok++
		case errors.Is(err, ErrCycle):
			cycle++
		default:
			t.Fatalf("unexpected error: %v", err)
		}
	}
	if e.hasCycle(t) {
		t.Fatalf("cycle in the tree (%d succeeded)", ok)
	}
	if ok != 1 || cycle != 1 {
		t.Fatalf("%d succeeded, %d refused (%v)", ok, cycle, errs)
	}
}

func TestCreateIntoBinnedFolderRefused(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.mustCreate(t, e.alice, fA, "binned", nil)
	if _, err := e.pool.Exec(ctx, `UPDATE folders SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1`, fA); err != nil {
		t.Fatal(err)
	}
	e.mustCreate(t, e.bob, fB, "bob's", nil)
	for name, parent := range map[string]string{"binned": fA, "another user's": fB, "missing": fE} {
		_, err := e.svc.Create(ctx, e.alice, "", CreateInput{ID: fC, Name: "child", ParentID: str(parent)})
		if err != ErrUnavailable {
			t.Errorf("create under a %s folder: %v", name, err)
		}
	}
	// Moving into a binned folder is refused the same way.
	e.mustCreate(t, e.alice, fD, "live", nil)
	if _, err := e.svc.Patch(ctx, e.alice, fD, "", PatchInput{BaseVersion: 1, ParentID: str(fA)}); err != ErrUnavailable {
		t.Errorf("move into a binned folder: %v", err)
	}
	// A binned folder itself cannot be patched.
	if _, err := e.svc.Patch(ctx, e.alice, fA, "", PatchInput{BaseVersion: 1, Name: str("x")}); !errors.Is(err, permission.ErrDeleted) {
		t.Errorf("patch a binned folder: %v", err)
	}
	var n int
	_ = e.pool.QueryRow(ctx, `SELECT count(*) FROM folders WHERE id = $1`, fC).Scan(&n)
	if n != 0 {
		t.Error("a refused create left a row")
	}
}

func TestNameLengthBounds(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	for name, in := range map[string]CreateInput{
		"empty name":   {ID: fA, Name: ""},
		"201 chars":    {ID: fA, Name: strings.Repeat("é", 201)},
		"nul":          {ID: fA, Name: "a\x00b"},
		"bad id":       {ID: "nope", Name: "x"},
		"bad parent":   {ID: fA, Name: "x", ParentID: str("nope")},
		"invalid utf8": {ID: fA, Name: "\xff"},
	} {
		if _, err := e.svc.Create(ctx, e.alice, "", in); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	f := e.mustCreate(t, e.alice, fA, strings.Repeat("é", 200), nil)
	if f.Name != strings.Repeat("é", 200) {
		t.Errorf("200 characters must be kept: %q", f.Name)
	}
	for name, in := range map[string]PatchInput{
		"empty name": {BaseVersion: 1, Name: str("")},
		"201 chars":  {BaseVersion: 1, Name: str(strings.Repeat("a", 201))},
		"bad parent": {BaseVersion: 1, ParentID: str("nope")},
	} {
		if _, err := e.svc.Patch(ctx, e.alice, fA, "", in); !errors.Is(err, ErrInvalid) {
			t.Errorf("patch %s: %v", name, err)
		}
	}
}

func TestIdempotentReplayReturnsTheStoredReply(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	in := CreateInput{ID: fA, Name: "once"}
	first, err := e.svc.Create(ctx, e.alice, "key-1", in)
	if err != nil {
		t.Fatal(err)
	}
	// The folder changes in between; the replay still answers what the first request answered.
	if _, err := e.svc.Patch(ctx, e.alice, fA, "", PatchInput{BaseVersion: 1, Name: str("renamed")}); err != nil {
		t.Fatal(err)
	}
	again, err := e.svc.Create(ctx, e.alice, "key-1", in)
	if err != nil || !again.Replay || again.Status != first.Status || again.Result.Folder.Name != "once" ||
		again.Result.Folder.Version != 1 || !again.Result.Folder.CreatedAt.Equal(first.Result.Folder.CreatedAt) {
		t.Fatalf("replay: %+v %v", again, err)
	}
	if _, err := e.svc.Create(ctx, e.alice, "key-1", CreateInput{ID: fA, Name: "other"}); !errors.Is(err, ErrIdempotencyMismatch) {
		t.Errorf("same key, other body: %v", err)
	}
	// Keys are per user: bob's key-1 is his own.
	if _, err := e.svc.Create(ctx, e.bob, "key-1", CreateInput{ID: fB, Name: "bob"}); err != nil {
		t.Errorf("bob's key: %v", err)
	}
	p1, err := e.svc.Patch(ctx, e.alice, fA, "key-2", PatchInput{BaseVersion: 2, Name: str("three")})
	if err != nil {
		t.Fatal(err)
	}
	p2, err := e.svc.Patch(ctx, e.alice, fA, "key-2", PatchInput{BaseVersion: 2, Name: str("three")})
	if err != nil || !p2.Replay || p2.Result.Folder.Version != p1.Result.Folder.Version {
		t.Fatalf("patch replay: %+v %v", p2, err)
	}
	// One row per write: the create, the rename, the patch; the replays added none.
	if got := e.folderRows(t, fA); strings.Join(got, ",") != "upsert:1,upsert:2,upsert:3" {
		t.Errorf("change rows: %v", got)
	}
}

func TestEveryWriteAppendsOneFolderChangeRow(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.mustCreate(t, e.alice, fA, "a", nil)
	e.mustCreate(t, e.alice, fB, "b", nil)
	if _, err := e.svc.Patch(ctx, e.alice, fA, "", PatchInput{BaseVersion: 1, Name: str("a2")}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Patch(ctx, e.alice, fA, "", PatchInput{BaseVersion: 2, ParentID: str(fB)}); err != nil {
		t.Fatal(err)
	}
	if got := e.folderRows(t, fA); strings.Join(got, ",") != "upsert:1,upsert:2,upsert:3" {
		t.Errorf("rows for A: %v", got)
	}
	if got := e.folderRows(t, fB); strings.Join(got, ",") != "upsert:1" {
		t.Errorf("rows for B (the parent of a move gets no row): %v", got)
	}
	var audience string
	_ = e.pool.QueryRow(ctx, `SELECT DISTINCT audience_user_id::text FROM change_log WHERE entity = 'folder'`).Scan(&audience)
	if audience != e.alice.Actor() {
		t.Errorf("audience %q", audience)
	}
}

func TestListPagesThroughLiveFolders(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	for _, id := range []string{fA, fB, fC, fD} {
		e.mustCreate(t, e.alice, id, "f", nil)
	}
	if _, err := e.pool.Exec(ctx, `UPDATE folders SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1`, fC); err != nil {
		t.Fatal(err)
	}
	p1, err := e.svc.List(ctx, e.alice, 2, "")
	if err != nil || len(p1.Items) != 2 || p1.Items[0].ID != fA || p1.Items[1].ID != fB || p1.NextAfter == nil {
		t.Fatalf("page 1: %+v %v", p1, err)
	}
	p2, err := e.svc.List(ctx, e.alice, 2, *p1.NextAfter)
	if err != nil || len(p2.Items) != 1 || p2.Items[0].ID != fD || p2.NextAfter != nil {
		t.Fatalf("page 2: %+v %v", p2, err)
	}
	none, err := e.svc.List(ctx, e.bob, 50, "")
	if err != nil || len(none.Items) != 0 {
		t.Fatalf("bob: %+v %v", none, err)
	}
	if _, err := e.svc.List(ctx, e.alice, 50, "!!"); !errors.Is(err, ErrBadCursor) {
		t.Errorf("bad cursor: %v", err)
	}
	if _, err := e.svc.List(ctx, e.alice, 0, ""); !errors.Is(err, ErrInvalid) {
		t.Errorf("limit 0: %v", err)
	}
}

func TestLiveFoldersReadsOnlyTheCallersLiveFolders(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.mustCreate(t, e.alice, fA, "a", nil)
	e.mustCreate(t, e.alice, fB, "b", nil)
	e.mustCreate(t, e.bob, fC, "c", nil)
	if _, err := e.pool.Exec(ctx, `UPDATE folders SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1`, fB); err != nil {
		t.Fatal(err)
	}
	tx, err := e.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	got, err := LiveFolders(ctx, tx, e.alice, []string{fA, fB, fC, fE})
	if err != nil || len(got) != 1 || got[fA].Name != "a" {
		t.Fatalf("live folders: %+v %v", got, err)
	}
}
