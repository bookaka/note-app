//go:build integration

package testdb_test

import (
	"context"
	"testing"

	"note/api/internal/testdb"
)

func TestEachCallGetsItsOwnMigratedDatabase(t *testing.T) {
	a := testdb.New(t)
	b := testdb.New(t)
	ctx := context.Background()
	if _, err := a.Exec(ctx, "create table only_in_a (id int)"); err != nil {
		t.Fatal(err)
	}
	var exists bool
	if err := b.QueryRow(ctx, "select to_regclass('only_in_a') is not null").Scan(&exists); err != nil || exists {
		t.Fatalf("database b must not see a's table (exists=%v err=%v)", exists, err)
	}
	var citext int
	if err := a.QueryRow(ctx, "select count(*) from pg_extension where extname = 'citext'").Scan(&citext); err != nil || citext != 1 {
		t.Fatalf("test databases must be migrated (citext=%d err=%v)", citext, err)
	}
}
