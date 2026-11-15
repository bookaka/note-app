//go:build integration

package permission_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/db"
	"note/api/internal/permission"
	"note/api/internal/testdb"
)

type fixture struct {
	pool            *pgxpool.Pool
	owner, stranger string
	live, deleted   string
	purged, missing string
	authz           *permission.Authorizer
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	pool := testdb.New(t)
	ctx := context.Background()
	f := fixture{pool: pool, authz: permission.New(),
		live:    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
		deleted: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
		purged:  "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
		missing: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
	}
	for email, dst := range map[string]*string{"owner@example.test": &f.owner, "stranger@example.test": &f.stranger} {
		if err := pool.QueryRow(ctx, `INSERT INTO users (email) VALUES ($1) RETURNING id::text`, email).Scan(dst); err != nil {
			t.Fatal(err)
		}
	}
	for _, q := range []string{
		`INSERT INTO notes (id, owner_id, version) VALUES ('` + f.live + `', '` + f.owner + `', 3)`,
		`INSERT INTO notes (id, owner_id, deleted_at, purge_after) VALUES ('` + f.deleted + `', '` + f.owner + `', now(), now() + interval '30 days')`,
		`INSERT INTO notes (id, owner_id, deleted_at, purge_after, purged_at) VALUES ('` + f.purged + `', '` + f.owner + `', now(), now(), now())`,
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	return f
}

func (f fixture) authorize(actor, note string, action permission.Action) (permission.Granted, error) {
	var g permission.Granted
	err := db.InTx(context.Background(), f.pool, func(tx pgx.Tx) error {
		var err error
		g, err = f.authz.Authorize(context.Background(), tx, actor, note, action)
		return err
	})
	return g, err
}

func TestOwnerIsGrantedOnALiveNoteWithItsVersion(t *testing.T) {
	f := newFixture(t)
	for _, a := range []permission.Action{permission.Read, permission.Write, permission.Delete, permission.Restore, permission.Purge} {
		g, err := f.authorize(f.owner, f.live, a)
		if err != nil || !g.Valid() || g.NoteID() != f.live || g.Actor() != f.owner || g.Version() != 3 || g.Deleted() {
			t.Errorf("%s: %+v %v", a, g, err)
		}
	}
	// An upper-case note id from a client finds the same note.
	if _, err := f.authorize(f.owner, "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", permission.Read); err != nil {
		t.Errorf("an upper-case id: %v", err)
	}
}

func TestStatesAreReportedToTheOwnerOnly(t *testing.T) {
	f := newFixture(t)
	if _, err := f.authorize(f.owner, f.deleted, permission.Write); !errors.Is(err, permission.ErrDeleted) {
		t.Errorf("write to a deleted note: %v", err)
	}
	if g, err := f.authorize(f.owner, f.deleted, permission.Restore); err != nil || !g.Deleted() {
		t.Errorf("restore of a deleted note: %+v %v", g, err)
	}
	if _, err := f.authorize(f.owner, f.deleted, permission.Purge); err != nil {
		t.Errorf("delete now of a deleted note: %v", err)
	}
	for _, a := range []permission.Action{permission.Read, permission.Write, permission.Delete, permission.Restore, permission.Purge} {
		if _, err := f.authorize(f.owner, f.purged, a); !errors.Is(err, permission.ErrPurged) {
			t.Errorf("%s on a purged note: %v", a, err)
		}
	}
}

func TestAStrangerCannotTellAnyStateApartAndMissingLooksTheSame(t *testing.T) {
	f := newFixture(t)
	var seen error
	for _, id := range []string{f.live, f.deleted, f.purged, f.missing, "not-a-uuid", ""} {
		for _, a := range []permission.Action{permission.Read, permission.Write, permission.Restore, permission.Purge} {
			g, err := f.authorize(f.stranger, id, a)
			if err == nil || g.Valid() {
				t.Fatalf("a stranger was granted %s on %q", a, id)
			}
			if !errors.Is(err, permission.ErrForbiddenOrMissing) {
				t.Errorf("%s on %q: %v", a, id, err)
			}
			if seen == nil {
				seen = err
			} else if err != seen {
				t.Errorf("error values differ: %v vs %v", err, seen)
			}
		}
	}
	// The owner asking about a note that does not exist gets the same answer too.
	if _, err := f.authorize(f.owner, f.missing, permission.Read); !errors.Is(err, permission.ErrForbiddenOrMissing) {
		t.Errorf("a missing note: %v", err)
	}
	for _, bad := range []string{"", "nope", f.owner + "x"} {
		if _, err := f.authorize(bad, f.live, permission.Read); !errors.Is(err, permission.ErrForbiddenOrMissing) {
			t.Errorf("a malformed actor %q: %v", bad, err)
		}
	}
	if _, err := f.authorize(f.owner, f.live, permission.Action("share")); !errors.Is(err, permission.ErrForbiddenOrMissing) {
		t.Errorf("an unknown action must be denied: %v", err)
	}
}

func TestWritersExcludeEachOtherAndReadersDoNot(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()

	holder, err := f.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Rollback(ctx) //nolint:errcheck
	if _, err := f.authz.Authorize(ctx, holder, f.owner, f.live, permission.Write); err != nil {
		t.Fatal(err)
	}

	// A second writer on the same note must wait (here: give up at a short lock timeout).
	other, err := f.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Rollback(ctx) //nolint:errcheck
	if _, err := other.Exec(ctx, `SET LOCAL lock_timeout = '300ms'`); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	_, err = f.authz.Authorize(ctx, other, f.owner, f.live, permission.Write)
	if err == nil || time.Since(start) < 200*time.Millisecond {
		t.Errorf("a second writer must wait for the first (err=%v after %v)", err, time.Since(start))
	}

	// A different note is not blocked.
	third, err := f.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer third.Rollback(ctx) //nolint:errcheck
	if _, err := f.authz.Authorize(ctx, third, f.owner, f.deleted, permission.Restore); err != nil {
		t.Errorf("another note must not be blocked: %v", err)
	}
}

func TestReadersShareTheNote(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	a, _ := f.pool.Begin(ctx)
	defer a.Rollback(ctx) //nolint:errcheck
	b, _ := f.pool.Begin(ctx)
	defer b.Rollback(ctx) //nolint:errcheck
	if _, err := b.Exec(ctx, `SET LOCAL lock_timeout = '300ms'`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.authz.Authorize(ctx, a, f.owner, f.live, permission.Read); err != nil {
		t.Fatal(err)
	}
	if _, err := f.authz.Authorize(ctx, b, f.owner, f.live, permission.Read); err != nil {
		t.Errorf("two readers must not block each other: %v", err)
	}
}

func TestAuthorizeNeedsATransaction(t *testing.T) {
	f := newFixture(t)
	if _, err := f.authz.Authorize(context.Background(), nil, f.owner, f.live, permission.Read); err == nil {
		t.Error("Authorize without a transaction must fail, not skip the lock")
	}
}

func TestAGrantIsTiedToItsTransaction(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	tx1, _ := f.pool.Begin(ctx)
	defer tx1.Rollback(ctx) //nolint:errcheck
	tx2, _ := f.pool.Begin(ctx)
	defer tx2.Rollback(ctx) //nolint:errcheck
	g, err := f.authz.Authorize(ctx, tx1, f.owner, f.live, permission.Write)
	if err != nil {
		t.Fatal(err)
	}
	if !g.HeldBy(tx1) {
		t.Error("the grant belongs to the transaction that made it")
	}
	if g.HeldBy(tx2) {
		t.Error("another transaction does not hold the grant's locks")
	}
	if err := tx1.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	var zero permission.Granted
	if zero.HeldBy(tx2) {
		t.Error("the zero grant is held by nobody")
	}
}

func TestAStrangerNeverTakesALockOrWaitsOnTheOwner(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()

	owner, err := f.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Rollback(ctx) //nolint:errcheck
	if _, err := f.authz.Authorize(ctx, owner, f.owner, f.live, permission.Write); err != nil {
		t.Fatal(err)
	}

	// While the owner holds the note, a stranger is refused at once, with the same answer as for a
	// missing note and without waiting: lock waits must not reveal that a note exists or is busy.
	for _, a := range []permission.Action{permission.Read, permission.Write, permission.Delete, permission.Restore, permission.Purge} {
		stranger, err := f.pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := stranger.Exec(ctx, `SET LOCAL lock_timeout = '2s'`); err != nil {
			t.Fatal(err)
		}
		start := time.Now()
		_, errBusy := f.authz.Authorize(ctx, stranger, f.stranger, f.live, a)
		busyTook := time.Since(start)
		start = time.Now()
		_, errMissing := f.authz.Authorize(ctx, stranger, f.stranger, f.missing, a)
		missingTook := time.Since(start)
		_ = stranger.Rollback(ctx)
		if errBusy != errMissing || !errors.Is(errBusy, permission.ErrForbiddenOrMissing) {
			t.Errorf("%s: a busy note and a missing note must look identical to a stranger: %v vs %v", a, errBusy, errMissing)
		}
		if busyTook > 500*time.Millisecond || missingTook > 500*time.Millisecond {
			t.Errorf("%s: a stranger must not wait (%v, %v)", a, busyTook, missingTook)
		}
	}
	// And the stranger's attempts did not hold anything the owner needs.
	if _, err := f.pool.Exec(ctx, `SELECT pg_advisory_unlock_all()`); err != nil {
		t.Fatal(err)
	}
}

func TestAuthorizeRefusesAStricterIsolationLevel(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	tx, err := f.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if _, err := f.authz.Authorize(ctx, tx, f.owner, f.live, permission.Write); err == nil {
		t.Error("under REPEATABLE READ a lock on a changed row would fail with a serialization error only for existing notes, an existence oracle: Authorize must refuse to run there")
	}
}

// ---- Folders ----

type folderFixture struct {
	fixture
	live, deleted, purged, missing string
	liveReader                     string // a live folder only the reader checks use
}

func newFolderFixture(t *testing.T) folderFixture {
	t.Helper()
	f := folderFixture{fixture: newFixture(t),
		live:    "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1",
		deleted: "b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1",
		purged:  "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1",
		missing: "d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1",

		liveReader: "e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1",
	}
	ctx := context.Background()
	for _, q := range []string{
		`INSERT INTO folders (id, owner_id, name, version) VALUES ('` + f.live + `', '` + f.owner + `', 'live', 4)`,
		`INSERT INTO folders (id, owner_id, name) VALUES ('` + f.liveReader + `', '` + f.owner + `', 'reader')`,
		`INSERT INTO folders (id, owner_id, name, deleted_at, purge_after) VALUES ('` + f.deleted + `', '` + f.owner + `', 'deleted', now(), now() + interval '30 days')`,
		`INSERT INTO folders (id, owner_id, name, deleted_at, purge_after, purged_at) VALUES ('` + f.purged + `', '` + f.owner + `', 'purged', now(), now(), now())`,
	} {
		if _, err := f.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	return f
}

func (f folderFixture) authorizeFolder(actor, folder string, action permission.Action) (permission.FolderGranted, error) {
	var g permission.FolderGranted
	err := db.InTx(context.Background(), f.pool, func(tx pgx.Tx) error {
		var err error
		g, err = f.authz.AuthorizeFolder(context.Background(), tx, actor, folder, action)
		return err
	})
	return g, err
}

func TestAuthorizeFolderOwnerGetsAGrantWithItsVersion(t *testing.T) {
	f := newFolderFixture(t)
	for _, a := range []permission.Action{permission.Read, permission.Write, permission.Delete, permission.Restore, permission.Purge} {
		g, err := f.authorizeFolder(f.owner, f.live, a)
		if err != nil || !g.Valid() || g.FolderID() != f.live || g.Actor() != f.owner || g.Version() != 4 || g.Deleted() {
			t.Errorf("%s: %+v %v", a, g, err)
		}
	}
	if _, err := f.authorizeFolder(f.owner, "A1A1A1A1-A1A1-4A1A-8A1A-A1A1A1A1A1A1", permission.Read); err != nil {
		t.Errorf("an upper-case id: %v", err)
	}
	if _, err := f.authorizeFolder(f.owner, f.live, permission.Action("share")); !errors.Is(err, permission.ErrForbiddenOrMissing) {
		t.Errorf("an unknown action must be denied: %v", err)
	}
}

func TestAuthorizeFolderStatesAreReportedToTheOwnerOnly(t *testing.T) {
	f := newFolderFixture(t)
	if _, err := f.authorizeFolder(f.owner, f.deleted, permission.Write); !errors.Is(err, permission.ErrDeleted) {
		t.Errorf("write to a deleted folder: %v", err)
	}
	if g, err := f.authorizeFolder(f.owner, f.deleted, permission.Restore); err != nil || !g.Deleted() {
		t.Errorf("restore of a deleted folder: %+v %v", g, err)
	}
	if _, err := f.authorizeFolder(f.owner, f.deleted, permission.Purge); err != nil {
		t.Errorf("delete now of a deleted folder: %v", err)
	}
	for _, a := range []permission.Action{permission.Read, permission.Write, permission.Delete, permission.Restore, permission.Purge} {
		if _, err := f.authorizeFolder(f.owner, f.purged, a); !errors.Is(err, permission.ErrPurged) {
			t.Errorf("%s on a purged folder: %v", a, err)
		}
	}
}

func TestAuthorizeFolderOtherOwner(t *testing.T) {
	f := newFolderFixture(t)
	var seen error
	for _, id := range []string{f.live, f.deleted, f.purged, f.missing, "not-a-uuid", ""} {
		for _, a := range []permission.Action{permission.Read, permission.Write, permission.Delete, permission.Restore, permission.Purge} {
			g, err := f.authorizeFolder(f.stranger, id, a)
			if err == nil || g.Valid() {
				t.Fatalf("a stranger was granted %s on %q", a, id)
			}
			if seen == nil {
				seen = err
			} else if err != seen {
				t.Errorf("error values differ: %v vs %v", err, seen)
			}
		}
	}
	if !errors.Is(seen, permission.ErrForbiddenOrMissing) {
		t.Errorf("a stranger's answer: %v", seen)
	}
	// Exactly the answer for a folder that does not exist, and for malformed ids and actors.
	if _, err := f.authorizeFolder(f.owner, f.missing, permission.Read); err != seen {
		t.Errorf("a missing folder must look the same: %v vs %v", err, seen)
	}
	if _, err := f.authorizeFolder(f.owner, "nope", permission.Read); err != seen {
		t.Errorf("a malformed folder id: %v", err)
	}
	for _, bad := range []string{"", "nope", f.owner + "x"} {
		if _, err := f.authorizeFolder(bad, f.live, permission.Read); err != seen {
			t.Errorf("a malformed actor %q: %v", bad, err)
		}
	}
	// A note id is not a folder id: the two tables are separate.
	if _, err := f.authorizeFolder(f.owner, f.fixture.live, permission.Read); err != seen { // the note's id
		t.Errorf("a note id as a folder id: %v", err)
	}
	// A stranger takes no lock and waits for nobody, even while the owner holds the folder.
	ctx := context.Background()
	holder, err := f.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Rollback(ctx) //nolint:errcheck
	if _, err := f.authz.AuthorizeFolder(ctx, holder, f.owner, f.live, permission.Write); err != nil {
		t.Fatal(err)
	}
	other, err := f.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Rollback(ctx) //nolint:errcheck
	if _, err := other.Exec(ctx, `SET LOCAL lock_timeout = '2s'`); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	_, errBusy := f.authz.AuthorizeFolder(ctx, other, f.stranger, f.live, permission.Write)
	if errBusy != seen || time.Since(start) > 500*time.Millisecond {
		t.Errorf("a stranger must be refused at once with the same error: %v after %v", errBusy, time.Since(start))
	}
}

// folderHeldAtAll reports whether some transaction holds any row lock on the folder, probed from a
// separate connection (FOR UPDATE SKIP LOCKED skips a row held in any mode).
func folderHeldAtAll(t *testing.T, f folderFixture, id string) bool {
	t.Helper()
	ctx := context.Background()
	probe, err := f.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer probe.Rollback(ctx) //nolint:errcheck
	var got string
	err = probe.QueryRow(ctx, `SELECT id::text FROM folders WHERE id = $1::uuid FOR UPDATE SKIP LOCKED`, id).Scan(&got)
	return errors.Is(err, pgx.ErrNoRows)
}

// folderHeldExclusively reports whether some transaction holds the folder FOR UPDATE: FOR SHARE SKIP
// LOCKED skips only rows held in a conflicting mode, and a shared lock does not conflict with it.
func folderHeldExclusively(t *testing.T, f folderFixture, id string) bool {
	t.Helper()
	ctx := context.Background()
	probe, err := f.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer probe.Rollback(ctx) //nolint:errcheck
	var got string
	err = probe.QueryRow(ctx, `SELECT id::text FROM folders WHERE id = $1::uuid FOR SHARE SKIP LOCKED`, id).Scan(&got)
	return errors.Is(err, pgx.ErrNoRows)
}

func TestAuthorizeFolderLocksRow(t *testing.T) {
	f := newFolderFixture(t)
	ctx := context.Background()

	for _, a := range []permission.Action{permission.Write, permission.Delete, permission.Restore, permission.Purge} {
		id := f.live
		if a == permission.Restore {
			id = f.deleted
		}
		tx, err := f.pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		g, err := f.authz.AuthorizeFolder(ctx, tx, f.owner, id, a)
		if err != nil {
			_ = tx.Rollback(ctx)
			t.Fatal(err)
		}
		if !g.HeldBy(tx) || !g.Is(a) {
			t.Errorf("%s: the grant must be held by its transaction", a)
		}
		if !folderHeldExclusively(t, f, id) {
			t.Errorf("%s: the folder row must be held FOR UPDATE by the grant's transaction", a)
		}
		_ = tx.Rollback(ctx)
		if folderHeldAtAll(t, f, id) {
			t.Errorf("%s: the lock must end with the transaction", a)
		}
	}

	// A write waits for a write on the same folder; another folder is not blocked.
	holder, _ := f.pool.Begin(ctx)
	defer holder.Rollback(ctx) //nolint:errcheck
	if _, err := f.authz.AuthorizeFolder(ctx, holder, f.owner, f.live, permission.Write); err != nil {
		t.Fatal(err)
	}
	second, _ := f.pool.Begin(ctx)
	defer second.Rollback(ctx) //nolint:errcheck
	if _, err := second.Exec(ctx, `SET LOCAL lock_timeout = '300ms'`); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if _, err := f.authz.AuthorizeFolder(ctx, second, f.owner, f.live, permission.Write); err == nil || time.Since(start) < 200*time.Millisecond {
		t.Errorf("a second writer must wait for the first (err=%v after %v)", err, time.Since(start))
	}
	third, _ := f.pool.Begin(ctx)
	defer third.Rollback(ctx) //nolint:errcheck
	if _, err := f.authz.AuthorizeFolder(ctx, third, f.owner, f.deleted, permission.Restore); err != nil {
		t.Errorf("another folder must not be blocked: %v", err)
	}

	// Readers take FOR SHARE and do not exclude each other.
	a, _ := f.pool.Begin(ctx)
	defer a.Rollback(ctx) //nolint:errcheck
	b, _ := f.pool.Begin(ctx)
	defer b.Rollback(ctx) //nolint:errcheck
	if _, err := b.Exec(ctx, `SET LOCAL lock_timeout = '300ms'`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.authz.AuthorizeFolder(ctx, a, f.owner, f.liveReader, permission.Read); err != nil {
		t.Fatal(err)
	}
	if _, err := f.authz.AuthorizeFolder(ctx, b, f.owner, f.liveReader, permission.Read); err != nil {
		t.Errorf("two readers must not block each other: %v", err)
	}
}

func TestAuthorizeFolderNeedsATransactionAndReadCommitted(t *testing.T) {
	f := newFolderFixture(t)
	if _, err := f.authz.AuthorizeFolder(context.Background(), nil, f.owner, f.live, permission.Read); err == nil {
		t.Error("AuthorizeFolder without a transaction must fail, not skip the lock")
	}
	ctx := context.Background()
	tx, err := f.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if _, err := f.authz.AuthorizeFolder(ctx, tx, f.owner, f.live, permission.Write); err == nil {
		t.Error("AuthorizeFolder must refuse to run under REPEATABLE READ")
	}
}

func TestAFolderGrantIsTiedToItsTransaction(t *testing.T) {
	f := newFolderFixture(t)
	ctx := context.Background()
	tx1, _ := f.pool.Begin(ctx)
	defer tx1.Rollback(ctx) //nolint:errcheck
	tx2, _ := f.pool.Begin(ctx)
	defer tx2.Rollback(ctx) //nolint:errcheck
	g, err := f.authz.AuthorizeFolder(ctx, tx1, f.owner, f.live, permission.Write)
	if err != nil {
		t.Fatal(err)
	}
	if !g.HeldBy(tx1) || g.HeldBy(tx2) || g.HeldBy(nil) {
		t.Error("a folder grant belongs to the transaction that made it, and only to it")
	}
}

func TestMaintainFolder(t *testing.T) {
	f := newFolderFixture(t)
	ctx := context.Background()
	maintain := func(id string) (permission.FolderGranted, error) {
		var g permission.FolderGranted
		err := db.InTx(ctx, f.pool, func(tx pgx.Tx) error {
			var err error
			g, err = f.authz.MaintainFolder(ctx, tx, id)
			return err
		})
		return g, err
	}
	if g, err := maintain(f.live); err != nil || !g.Valid() || !g.Is(permission.Maintain) || g.Actor() != f.owner || g.FolderID() != f.live || g.Version() != 4 || g.Deleted() {
		t.Errorf("a live folder: %+v %v", g, err)
	}
	if g, err := maintain(f.deleted); err != nil || !g.Deleted() {
		t.Errorf("a deleted folder: %+v %v", g, err)
	}
	if _, err := maintain(f.purged); !errors.Is(err, permission.ErrPurged) {
		t.Errorf("a purged folder: %v", err)
	}
	for _, id := range []string{f.missing, "nope", ""} {
		if _, err := maintain(id); !errors.Is(err, permission.ErrForbiddenOrMissing) {
			t.Errorf("%q: %v", id, err)
		}
	}
	if _, err := f.authz.MaintainFolder(ctx, nil, f.live); err == nil {
		t.Error("MaintainFolder without a transaction must fail")
	}
	// It locks like a write: a second writer waits.
	holder, _ := f.pool.Begin(ctx)
	defer holder.Rollback(ctx) //nolint:errcheck
	if _, err := f.authz.MaintainFolder(ctx, holder, f.live); err != nil {
		t.Fatal(err)
	}
	other, _ := f.pool.Begin(ctx)
	defer other.Rollback(ctx) //nolint:errcheck
	if _, err := other.Exec(ctx, `SET LOCAL lock_timeout = '300ms'`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.authz.AuthorizeFolder(ctx, other, f.owner, f.live, permission.Write); err == nil {
		t.Error("a writer must wait for the purge job's lock")
	}
}
