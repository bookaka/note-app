//go:build integration

package db_test

import (
	"context"
	"errors"
	"os"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"note/api/internal/db"
	"note/api/internal/testdb"
)

func TestMigrateAppliesAndIsIdempotent(t *testing.T) {
	pool := testdb.NewEmpty(t)
	ctx := context.Background()
	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatalf("second migrate should be a no-op: %v", err)
	}
	var n int
	if err := pool.QueryRow(ctx, "select count(*) from pg_extension where extname = 'citext'").Scan(&n); err != nil || n != 1 {
		t.Fatalf("citext extension missing (n=%d, err=%v)", n, err)
	}
}

func TestInTxSetsTimeoutsAndCommits(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
		var lock, stmt string
		if err := tx.QueryRow(ctx, "show lock_timeout").Scan(&lock); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, "show statement_timeout").Scan(&stmt); err != nil {
			return err
		}
		if lock != "3s" || stmt != "10s" {
			t.Errorf("timeouts = %s / %s", lock, stmt)
		}
		_, err := tx.Exec(ctx, "create table t1 (id int)")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	var exists bool
	if err := pool.QueryRow(ctx, "select to_regclass('t1') is not null").Scan(&exists); err != nil || !exists {
		t.Fatalf("committed table missing (%v, %v)", exists, err)
	}
}

func TestInTxRollsBackOnErrorAndOnPanic(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	boom := errors.New("boom")
	err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "create table t2 (id int)"); err != nil {
			return err
		}
		return boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("expected the function's error, got %v", err)
	}
	func() {
		defer func() { _ = recover() }()
		_ = db.InTx(ctx, pool, func(tx pgx.Tx) error {
			_, _ = tx.Exec(ctx, "create table t3 (id int)")
			panic("kaboom")
		})
	}()
	var n int
	if err := pool.QueryRow(ctx, "select count(*) from pg_class where relname in ('t2','t3')").Scan(&n); err != nil || n != 0 {
		t.Fatalf("rolled back tables still exist (n=%d, err=%v)", n, err)
	}
}

func TestInTxLockTimeoutFires(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, "create table locked (id int); insert into locked values (1)"); err != nil {
		t.Fatal(err)
	}
	holder, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Rollback(ctx) //nolint:errcheck
	if _, err := holder.Exec(ctx, "lock table locked in access exclusive mode"); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	err = db.InTx(ctx, pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, "update locked set id = 2")
		return err
	})
	if err == nil {
		t.Fatal("expected a lock timeout error")
	}
	if elapsed := time.Since(start); elapsed < 2*time.Second || elapsed > 8*time.Second {
		t.Errorf("lock timeout took %v, expected about 3s", elapsed)
	}
}

func TestMigrateDetectsAnEditedAppliedMigration(t *testing.T) {
	pool := testdb.NewEmpty(t)
	ctx := context.Background()
	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := pool.QueryRow(ctx, "select count(*) from schema_migration_hashes").Scan(&n); err != nil || n < 1 {
		t.Fatalf("hashes must be recorded when migrations are applied (n=%d, err=%v)", n, err)
	}
	// Simulate "the file was edited after it was applied": the recorded hash no longer matches.
	if _, err := pool.Exec(ctx, "update schema_migration_hashes set sha256 = 'tampered' where name = '0001_extensions.sql'"); err != nil {
		t.Fatal(err)
	}
	err := db.Migrate(ctx, pool)
	if err == nil || !strings.Contains(err.Error(), "0001_extensions.sql") {
		t.Fatalf("expected an error naming the edited migration, got %v", err)
	}
}

func TestInTxRollsBackWhenTheFunctionExitsWithoutReturning(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = db.InTx(ctx, pool, func(tx pgx.Tx) error {
			_, _ = tx.Exec(ctx, "create table goexit_t (id int)")
			runtime.Goexit() // what t.FailNow does inside the function
			return nil
		})
	}()
	<-done
	var n int
	if err := pool.QueryRow(ctx, "select count(*) from pg_class where relname = 'goexit_t'").Scan(&n); err != nil || n != 0 {
		t.Fatalf("the abandoned transaction must be rolled back (n=%d, err=%v)", n, err)
	}
}

func TestNotesTableConstraints(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	var owner string
	if err := pool.QueryRow(ctx, `INSERT INTO users (email) VALUES ('o@example.test') RETURNING id::text`).Scan(&owner); err != nil {
		t.Fatal(err)
	}
	insert := func(extra string) error {
		_, err := pool.Exec(ctx, `INSERT INTO notes (id, owner_id`+strings.SplitN(extra, "|", 2)[0]+`) VALUES (gen_random_uuid(), '`+owner+`'`+strings.SplitN(extra, "|", 2)[1]+`)`)
		return err
	}
	if err := insert("|"); err != nil {
		t.Fatalf("a plain note must be accepted: %v", err)
	}
	cases := map[string]string{
		"title too long":               ", title|, '" + strings.Repeat("t", 501) + "'",
		"folder too long":              ", folder|, '" + strings.Repeat("f", 201) + "'",
		"too many tags":                ", tags|, ARRAY(SELECT 'x' FROM generate_series(1, 51))",
		"deleted without purge_after":  ", deleted_at|, now()",
		"purge_after without deleted":  ", purge_after|, now()",
		"purged but never deleted":     ", purged_at|, now()",
		"recovered_from without a key": ", recovered_from|, gen_random_uuid()",
		"version zero":                 ", version|, 0",
	}
	for name, extra := range cases {
		if err := insert(extra); err == nil {
			t.Errorf("%s: the database must refuse it", name)
		}
	}
	if err := insert(", deleted_at, purge_after, purged_at|, now(), now() + interval '30 days', now()"); err != nil {
		t.Errorf("a purged note (deleted, with purge_after and purged_at) is valid: %v", err)
	}
	// A recovered copy is unique per (source note, owner, key).
	src := "3f2b1c1e-0d7a-4c63-9d57-0f6b2f1a9e11"
	copyStmt := `INSERT INTO notes (id, owner_id, recovered_from, recovered_key) VALUES (gen_random_uuid(), $1, $2, 'ref-1')`
	if _, err := pool.Exec(ctx, copyStmt, owner, src); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, copyStmt, owner, src); err == nil {
		t.Error("a second recovered copy with the same key must be refused")
	}
	if _, err := pool.Exec(ctx, `DELETE FROM users WHERE id::text = $1`, owner); err == nil {
		t.Error("a user who owns notes cannot be deleted")
	}
}

// Rows written under migrations up to 0010 keep working when 0011 is applied: they read as note
// rows and the old shape of the log still satisfies the new check.
func TestMigrationKeepsOldRows(t *testing.T) {
	pool := testdb.NewEmpty(t)
	ctx := context.Background()
	sqlDB := stdlib.OpenDBFromPool(pool)
	defer sqlDB.Close()
	provider, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 10); err != nil {
		t.Fatal(err)
	}
	const noteID = "3f2b1c1e-0d7a-4c63-9d57-0f6b2f1a9e11"
	var owner string
	if err := pool.QueryRow(ctx, `INSERT INTO users (email) VALUES ('old@example.test') RETURNING id::text`).Scan(&owner); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO notes (id, owner_id, title) VALUES ($1, $2, 'old')`, noteID, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE change_counter SET value = value + 1;
		INSERT INTO change_log (seq, audience_user_id, note_id, kind, note_version)
		VALUES ((SELECT value FROM change_counter), '`+owner+`', '`+noteID+`', 'upsert', 1)`); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	var entity, noteIDOut string
	var folderID *string
	if err := pool.QueryRow(ctx, `SELECT entity, note_id::text, folder_id::text FROM change_log`).Scan(&entity, &noteIDOut, &folderID); err != nil {
		t.Fatal(err)
	}
	if entity != "note" || noteIDOut != noteID || folderID != nil {
		t.Errorf("old row = %q %q %v, want a note row", entity, noteIDOut, folderID)
	}
	var folderCol, deletedWith *string
	if err := pool.QueryRow(ctx, `SELECT folder_id::text, deleted_with::text FROM notes WHERE id = $1`, noteID).Scan(&folderCol, &deletedWith); err != nil {
		t.Fatal(err)
	}
	if folderCol != nil || deletedWith != nil {
		t.Errorf("an old note must have no folder_id and no deleted_with, got %v %v", folderCol, deletedWith)
	}
}

func TestFoldersTableConstraints(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	var owner string
	if err := pool.QueryRow(ctx, `INSERT INTO users (email) VALUES ('f@example.test') RETURNING id::text`).Scan(&owner); err != nil {
		t.Fatal(err)
	}
	insertName := func(name string) error {
		_, err := pool.Exec(ctx, `INSERT INTO folders (id, owner_id, name) VALUES (gen_random_uuid(), $1, $2)`, owner, name)
		return err
	}
	insert := func(extra string) error {
		parts := strings.SplitN(extra, "|", 2)
		_, err := pool.Exec(ctx, `INSERT INTO folders (id, owner_id, name`+parts[0]+`) VALUES (gen_random_uuid(), '`+owner+`', 'f'`+parts[1]+`)`)
		return err
	}
	if err := insert("|"); err != nil {
		t.Fatalf("a plain folder must be accepted: %v", err)
	}
	if err := insertName(""); err == nil {
		t.Error("an empty name must be refused")
	}
	if err := insertName(strings.Repeat("n", 201)); err == nil {
		t.Error("a 201-character name must be refused")
	}
	if err := insertName(strings.Repeat("n", 200)); err != nil {
		t.Errorf("a 200-character name is valid: %v", err)
	}
	for name, extra := range map[string]string{
		"deleted without purge_after": ", deleted_at|, now()",
		"purge_after without deleted": ", purge_after|, now()",
		"purged but never deleted":    ", purged_at|, now()",
		"version zero":                ", version|, 0",
		"parent that does not exist":  ", parent_id|, gen_random_uuid()",
	} {
		if err := insert(extra); err == nil {
			t.Errorf("%s: the database must refuse it", name)
		}
	}
	if err := insert(", deleted_at, purge_after, purged_at|, now(), now() + interval '30 days', now()"); err != nil {
		t.Errorf("a purged folder is valid: %v", err)
	}
	var folder string
	if err := pool.QueryRow(ctx, `SELECT id::text FROM folders LIMIT 1`).Scan(&folder); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO notes (id, owner_id, folder_id, deleted_with) VALUES (gen_random_uuid(), $1, $2, $2)`, owner, folder); err != nil {
		t.Errorf("a note in a folder: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO notes (id, owner_id, folder_id) VALUES (gen_random_uuid(), $1, gen_random_uuid())`, owner); err == nil {
		t.Error("a note pointing at a missing folder must be refused")
	}
}
