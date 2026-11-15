//go:build integration

package changelog_test

import (
	"context"
	"fmt"
	"math/rand"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/changelog"
	"note/api/internal/db"
	"note/api/internal/testdb"
)

func newUser(t *testing.T, pool *pgxpool.Pool, email string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(), `INSERT INTO users (email) VALUES ($1) RETURNING id::text`, email).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func appendOne(ctx context.Context, pool *pgxpool.Pool, audience, kind string, version int64, pause func(), rollback bool) (int64, error) {
	var seq int64
	err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
		s, err := changelog.Append(ctx, tx, audience, "3f2b1c1e-0d7a-4c63-9d57-0f6b2f1a9e11", kind, version)
		if err != nil {
			return err
		}
		seq = s
		pause() // the commit is delayed after the number was handed out
		if rollback {
			return fmt.Errorf("rolled back on purpose")
		}
		return nil
	})
	return seq, err
}

// The central guarantee: a reader never sees a smaller sequence number after a larger one, even
// when writers commit late, roll back, or run in parallel.
func TestReadersNeverSeeANumberOutOfOrderUnderConcurrentWriters(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	audience := newUser(t, pool, "a@example.test")

	const writers = 40
	var wg sync.WaitGroup
	var mu sync.Mutex
	committed := map[int64]bool{}
	done := make(chan struct{})

	var seen []int64
	var readerErr error
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		var cursor int64
		for {
			rows, _, err := changelog.List(ctx, pool, audience, cursor, 100)
			if err != nil {
				readerErr = err
				return
			}
			for _, r := range rows {
				seen = append(seen, r.Seq)
				cursor = r.Seq
			}
			select {
			case <-done:
				// The writers are finished: page until nothing is left (and fail loudly on an error,
				// so a rejected call cannot hide missing rows).
				for {
					rows, more, err := changelog.List(ctx, pool, audience, cursor, changelog.MaxLimit)
					if err != nil {
						readerErr = err
						return
					}
					for _, r := range rows {
						seen = append(seen, r.Seq)
						cursor = r.Seq
					}
					if !more {
						return
					}
				}
			default:
				time.Sleep(time.Millisecond)
			}
		}
	}()

	for i := 0; i < writers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			rng := rand.New(rand.NewSource(int64(i)))
			rollback := i%5 == 0
			seq, err := appendOne(ctx, pool, audience, "upsert", int64(i+1),
				func() { time.Sleep(time.Duration(rng.Intn(6)) * time.Millisecond) }, rollback)
			if !rollback && err != nil {
				t.Errorf("writer %d: %v", i, err)
				return
			}
			if !rollback {
				mu.Lock()
				committed[seq] = true
				mu.Unlock()
			}
		}(i)
	}
	wg.Wait()
	close(done)
	<-readerDone
	if readerErr != nil {
		t.Fatal(readerErr)
	}

	for i := 1; i < len(seen); i++ {
		if seen[i] <= seen[i-1] {
			t.Fatalf("the reader saw %d after %d: the cursor can skip or repeat rows", seen[i], seen[i-1])
		}
	}
	// Every committed number was seen, none of the rolled-back ones, and (because a rollback also
	// undoes the counter) the numbers have no gaps.
	if len(seen) != len(committed) {
		t.Fatalf("the reader saw %d rows, %d were committed", len(seen), len(committed))
	}
	var want []int64
	for s := range committed {
		want = append(want, s)
	}
	sort.Slice(want, func(i, j int) bool { return want[i] < want[j] })
	for i, s := range want {
		if seen[i] != s || s != int64(i+1) {
			t.Fatalf("committed sequence numbers must be 1..%d without gaps, got %v", len(want), want)
		}
	}
}

func TestRowsComeBackInCommitOrderWithPagingAndAudienceIsolation(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	a, b := newUser(t, pool, "a@example.test"), newUser(t, pool, "b@example.test")
	for i := 0; i < 7; i++ {
		who := a
		if i%2 == 1 {
			who = b
		}
		if _, err := appendOne(ctx, pool, who, "upsert", int64(i+1), func() {}, false); err != nil {
			t.Fatal(err)
		}
	}
	first, more, err := changelog.List(ctx, pool, a, 0, 2)
	if err != nil || len(first) != 2 || !more {
		t.Fatalf("page 1: %v more=%v err=%v", first, more, err)
	}
	second, more, err := changelog.List(ctx, pool, a, first[1].Seq, 2)
	if err != nil || len(second) != 2 || more || second[0].Seq <= first[1].Seq {
		t.Fatalf("page 2: %v more=%v err=%v", second, more, err)
	}
	rest, more, err := changelog.List(ctx, pool, a, second[1].Seq, 10)
	if err != nil || len(rest) != 0 || more {
		t.Fatalf("the user a has four rows in all: rest=%v more=%v err=%v", rest, more, err)
	}
	for _, r := range append(append(first, second...), rest...) {
		if r.AudienceUserID != a {
			t.Errorf("a row for %s leaked into %s's feed", r.AudienceUserID, a)
		}
	}
	all, _, _ := changelog.List(ctx, pool, b, 0, 100)
	if len(all) != 3 {
		t.Errorf("user b has 3 rows, got %d", len(all))
	}
}

func TestAForgedInsertIsRejectedByTheDatabase(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	a := newUser(t, pool, "a@example.test")
	if _, err := appendOne(ctx, pool, a, "upsert", 1, func() {}, false); err != nil {
		t.Fatal(err)
	}
	for name, stmt := range map[string]string{
		"a made-up number":           `INSERT INTO change_log (seq, audience_user_id, note_id, kind, note_version) VALUES (999, '` + a + `', gen_random_uuid(), 'upsert', 1)`,
		"a reused number":            `INSERT INTO change_log (seq, audience_user_id, note_id, kind, note_version) VALUES (1, '` + a + `', gen_random_uuid(), 'upsert', 1)`,
		"a kind that does not exist": `UPDATE change_counter SET value = value + 1; INSERT INTO change_log (seq, audience_user_id, note_id, kind, note_version) VALUES ((SELECT value FROM change_counter), '` + a + `', gen_random_uuid(), 'other', 1)`,
	} {
		if _, err := pool.Exec(ctx, stmt); err == nil {
			t.Errorf("%s: the database must refuse it", name)
		}
	}
	rows, _, _ := changelog.List(ctx, pool, a, 0, 100)
	if len(rows) != 1 {
		t.Errorf("only the one legitimate row may exist, got %d", len(rows))
	}
}

func TestAppendRejectsBadArguments(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	a := newUser(t, pool, "a@example.test")
	for name, args := range map[string][4]string{
		"bad kind":     {a, "3f2b1c1e-0d7a-4c63-9d57-0f6b2f1a9e11", "weird", "1"},
		"bad audience": {"not-a-uuid", "3f2b1c1e-0d7a-4c63-9d57-0f6b2f1a9e11", "upsert", "1"},
		"bad note id":  {a, "nope", "upsert", "1"},
	} {
		err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
			_, err := changelog.Append(ctx, tx, args[0], args[1], args[2], 1)
			return err
		})
		if err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
	// A user that does not exist cannot be an audience.
	err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
		_, err := changelog.Append(ctx, tx, "00000000-0000-0000-0000-000000000000", "3f2b1c1e-0d7a-4c63-9d57-0f6b2f1a9e11", "upsert", 1)
		return err
	})
	if err == nil {
		t.Error("an unknown audience must be refused")
	}
}

func TestListRejectsAbsurdArguments(t *testing.T) {
	pool := testdb.New(t)
	a := newUser(t, pool, "a@example.test")
	ctx := context.Background()
	if _, _, err := changelog.List(ctx, pool, a, -1, 10); err == nil {
		t.Error("a negative cursor must be refused")
	}
	if _, _, err := changelog.List(ctx, pool, a, 0, 0); err == nil {
		t.Error("limit 0 must be refused")
	}
	if _, _, err := changelog.List(ctx, pool, a, 0, 201); err == nil {
		t.Error("limit above 200 must be refused")
	}
	if _, _, err := changelog.List(ctx, pool, "not-a-uuid", 0, 10); err == nil {
		t.Error("a malformed audience must be refused")
	}
}

// One transaction may write rows for several audiences. They take consecutive numbers and become
// visible together: a reader that sees the first has already seen the second.
func TestRowsOfOneTransactionForSeveralAudiencesBecomeVisibleTogether(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	a, b := newUser(t, pool, "a@example.test"), newUser(t, pool, "b@example.test")

	const writers = 30
	var wg sync.WaitGroup
	done := make(chan struct{})
	var violations []string
	var readerErr error
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		var cursor int64
		for {
			// Read A first, then B: B is read later, so it must contain the partner of every row seen in A.
			aRows, _, err := changelog.List(ctx, pool, a, cursor, changelog.MaxLimit)
			if err != nil {
				readerErr = err
				return
			}
			bRows, _, err := changelog.List(ctx, pool, b, 0, changelog.MaxLimit)
			if err != nil {
				readerErr = err
				return
			}
			have := map[int64]bool{}
			for _, r := range bRows {
				have[r.Seq] = true
			}
			for _, r := range aRows {
				cursor = r.Seq
				if !have[r.Seq+1] {
					violations = append(violations, fmt.Sprintf("saw %d for A but its partner %d for B was not visible", r.Seq, r.Seq+1))
				}
			}
			select {
			case <-done:
				return
			default:
				time.Sleep(time.Millisecond)
			}
		}
	}()
	for i := 0; i < writers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			rng := rand.New(rand.NewSource(int64(i)))
			err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
				for _, who := range []string{a, b} {
					if _, err := changelog.Append(ctx, tx, who, "3f2b1c1e-0d7a-4c63-9d57-0f6b2f1a9e11", "upsert", int64(i)); err != nil {
						return err
					}
				}
				time.Sleep(time.Duration(rng.Intn(5)) * time.Millisecond)
				return nil
			})
			if err != nil {
				t.Errorf("writer %d: %v", i, err)
			}
		}(i)
	}
	wg.Wait()
	close(done)
	<-readerDone
	if readerErr != nil {
		t.Fatal(readerErr)
	}
	if len(violations) > 0 {
		t.Fatalf("%d violations, first: %s", len(violations), violations[0])
	}
}

const (
	noteX   = "3f2b1c1e-0d7a-4c63-9d57-0f6b2f1a9e11"
	folderY = "8a1d4f55-2b0e-4f0a-8c7d-5e9a3b6c1d22"
)

// Notes and folders share one counter: interleaved appends take consecutive numbers and List
// returns them in that order with the right entity and id.
func TestAppendFolderKeepsSeqOrder(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	a := newUser(t, pool, "a@example.test")

	var seqs []int64
	err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
		for i := 0; i < 6; i++ {
			var s int64
			var err error
			if i%2 == 0 {
				s, err = changelog.Append(ctx, tx, a, noteX, changelog.KindUpsert, int64(i+1))
			} else {
				s, err = changelog.AppendFolder(ctx, tx, a, folderY, changelog.KindUpsert, int64(i+1))
			}
			if err != nil {
				return err
			}
			seqs = append(seqs, s)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for i := 1; i < len(seqs); i++ {
		if seqs[i] != seqs[i-1]+1 {
			t.Fatalf("one counter must hand out consecutive numbers, got %v", seqs)
		}
	}
	rows, more, err := changelog.List(ctx, pool, a, 0, 100)
	if err != nil || more || len(rows) != 6 {
		t.Fatalf("List = %d rows, more=%v, err=%v", len(rows), more, err)
	}
	for i, r := range rows {
		if r.Seq != seqs[i] || r.NoteVersion != int64(i+1) {
			t.Errorf("row %d out of order: %+v", i, r)
		}
		if i%2 == 0 {
			if r.Entity != changelog.EntityNote || r.NoteID != noteX || r.FolderID != "" {
				t.Errorf("row %d must be a note row: %+v", i, r)
			}
		} else if r.Entity != changelog.EntityFolder || r.FolderID != folderY || r.NoteID != "" {
			t.Errorf("row %d must be a folder row: %+v", i, r)
		}
	}

	// Concurrent writers of both kinds still produce a gap-free, ordered log.
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
				var err error
				if i%2 == 0 {
					_, err = changelog.Append(ctx, tx, a, noteX, changelog.KindUpsert, 1)
				} else {
					_, err = changelog.AppendFolder(ctx, tx, a, folderY, changelog.KindTombstone, 1)
				}
				return err
			})
			if err != nil {
				t.Error(err)
			}
		}(i)
	}
	wg.Wait()
	all, _, err := changelog.List(ctx, pool, a, 0, changelog.MaxLimit)
	if err != nil || len(all) != 26 {
		t.Fatalf("expected 26 rows, got %d (err=%v)", len(all), err)
	}
	for i := 1; i < len(all); i++ {
		if all[i].Seq != all[i-1].Seq+1 {
			t.Fatalf("gap or disorder at %d: %d then %d", i, all[i-1].Seq, all[i].Seq)
		}
	}
}

func TestAppendFolderRejectsBadArguments(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	a := newUser(t, pool, "a@example.test")
	for name, args := range map[string][3]string{
		"bad kind":      {a, folderY, "weird"},
		"bad audience":  {"not-a-uuid", folderY, "upsert"},
		"bad folder id": {a, "nope", "upsert"},
	} {
		err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
			_, err := changelog.AppendFolder(ctx, tx, args[0], args[1], args[2], 1)
			return err
		})
		if err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}

// The database itself refuses a row that names both ids, neither, or the wrong one for its entity.
func TestChangeRowCheck(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	a := newUser(t, pool, "a@example.test")
	insert := func(cols, vals string) error {
		_, err := pool.Exec(ctx, `UPDATE change_counter SET value = value + 1;
			INSERT INTO change_log (seq, audience_user_id, kind, note_version`+cols+`)
			VALUES ((SELECT value FROM change_counter), '`+a+`', 'upsert', 1`+vals+`)`)
		return err
	}
	bad := map[string][2]string{
		"both ids (note)":           {", entity, note_id, folder_id", ", 'note', '" + noteX + "', '" + folderY + "'"},
		"both ids (folder)":         {", entity, note_id, folder_id", ", 'folder', '" + noteX + "', '" + folderY + "'"},
		"neither id (note)":         {", entity", ", 'note'"},
		"neither id (folder)":       {", entity", ", 'folder'"},
		"note entity, folder id":    {", entity, folder_id", ", 'note', '" + folderY + "'"},
		"folder entity, note id":    {", entity, note_id", ", 'folder', '" + noteX + "'"},
		"unknown entity":            {", entity, note_id", ", 'tag', '" + noteX + "'"},
		"default entity, no ids":    {"", ""},
		"default entity, folder id": {", folder_id", ", '" + folderY + "'"},
	}
	for name, c := range bad {
		if err := insert(c[0], c[1]); err == nil {
			t.Errorf("%s: the database must refuse it", name)
		}
	}
	// Controls: the valid shapes are accepted, and the default entity is 'note'.
	if err := insert(", entity, note_id", ", 'note', '"+noteX+"'"); err != nil {
		t.Errorf("a note row must be accepted: %v", err)
	}
	if err := insert(", entity, folder_id", ", 'folder', '"+folderY+"'"); err != nil {
		t.Errorf("a folder row must be accepted: %v", err)
	}
	if err := insert(", note_id", ", '"+noteX+"'"); err != nil {
		t.Errorf("a row without entity defaults to a note row: %v", err)
	}
	rows, _, _ := changelog.List(ctx, pool, a, 0, 100)
	if len(rows) != 3 {
		t.Errorf("only the three valid rows may exist, got %d", len(rows))
	}
}
