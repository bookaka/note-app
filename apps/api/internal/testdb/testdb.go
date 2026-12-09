// Package testdb gives each test its own database on one shared Postgres server. A migrated
// template database (named after the migration hashes) is built once and copied per test.
package testdb

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/url"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/db"
)

const adminEnv = "TEST_DATABASE_ADMIN_URL"

func adminURL(t testing.TB) string {
	t.Helper()
	u := os.Getenv(adminEnv)
	if u == "" {
		t.Skipf("%s is not set; integration tests need a Postgres server (see apps/api/README.md)", adminEnv)
	}
	return u
}

func withDatabase(raw, name string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("testdb: %s is not a valid URL", adminEnv)
	}
	u.Path = "/" + name
	return u.String(), nil
}

func randomName(prefix string) string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return prefix + hex.EncodeToString(b)
}

// templateName names the template after the migration manifest, so a changed set of
// migrations builds a fresh template.
func templateName() (string, error) {
	text, err := db.ManifestText()
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(text))
	return "note_tpl_" + hex.EncodeToString(sum[:6]), nil
}

// NewEmpty returns a pool on a new, empty database (no migrations applied).
func NewEmpty(t testing.TB) *pgxpool.Pool {
	t.Helper()
	return create(t, "")
}

// New returns a pool on a new database that already has every migration applied.
func New(t testing.TB) *pgxpool.Pool {
	t.Helper()
	tpl, err := templateName()
	if err != nil {
		t.Fatal(err)
	}
	ensureTemplate(t, tpl)
	return create(t, tpl)
}

func create(t testing.TB, template string) *pgxpool.Pool {
	t.Helper()
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, adminURL(t))
	if err != nil {
		t.Fatalf("testdb: cannot reach the admin database: %s", errClass(err))
	}
	defer admin.Close(ctx)
	name := randomName("note_t_")
	stmt := "CREATE DATABASE " + pgx.Identifier{name}.Sanitize()
	if template != "" {
		// Postgres refuses to copy a template that another session is copying at the same moment,
		// so copies are serialized with the same lock that guards building the template.
		if _, err := admin.Exec(ctx, "SELECT pg_advisory_lock(727274)"); err != nil {
			t.Fatalf("testdb: lock: %s", errClass(err))
		}
		defer admin.Exec(ctx, "SELECT pg_advisory_unlock(727274)") //nolint:errcheck
		stmt += " TEMPLATE " + pgx.Identifier{template}.Sanitize()
	}
	if _, err := admin.Exec(ctx, stmt); err != nil {
		t.Fatalf("testdb: create database: %s", errClass(err))
	}
	target, err := withDatabase(adminURL(t), name)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := pgxpool.ParseConfig(target)
	if err != nil {
		t.Fatalf("testdb: connect: %s", errClass(err))
	}
	// pgxpool defaults to max(4, CPUs). A test that holds several transactions at once (for locks)
	// would pass on a many-core machine and wait forever for a connection on a 2-core CI runner,
	// so the size must not depend on the machine.
	cfg.MaxConns = 16
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatalf("testdb: connect: %s", errClass(err))
	}
	t.Cleanup(func() {
		pool.Close()
		c, err := pgx.Connect(context.Background(), adminURL(t))
		if err != nil {
			return
		}
		defer c.Close(context.Background())
		_, _ = c.Exec(context.Background(), "DROP DATABASE IF EXISTS "+pgx.Identifier{name}.Sanitize()+" WITH (FORCE)")
	})
	return pool
}

// ensureTemplate builds the migrated template once, guarded by an advisory lock so that
// several test processes do not race.
func ensureTemplate(t testing.TB, tpl string) {
	t.Helper()
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, adminURL(t))
	if err != nil {
		t.Fatalf("testdb: cannot reach the admin database: %s", errClass(err))
	}
	defer admin.Close(ctx)
	if _, err := admin.Exec(ctx, "SELECT pg_advisory_lock(727274)"); err != nil {
		t.Fatalf("testdb: lock: %s", errClass(err))
	}
	defer admin.Exec(ctx, "SELECT pg_advisory_unlock(727274)") //nolint:errcheck
	var exists bool
	if err := admin.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)", tpl).Scan(&exists); err != nil {
		t.Fatalf("testdb: %s", errClass(err))
	}
	if exists {
		return
	}
	building := tpl + "_building"
	_, _ = admin.Exec(ctx, "DROP DATABASE IF EXISTS "+pgx.Identifier{building}.Sanitize()+" WITH (FORCE)")
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+pgx.Identifier{building}.Sanitize()); err != nil {
		t.Fatalf("testdb: create template: %s", errClass(err))
	}
	target, err := withDatabase(adminURL(t), building)
	if err != nil {
		t.Fatal(err)
	}
	pool, err := pgxpool.New(ctx, target)
	if err != nil {
		t.Fatalf("testdb: connect template: %s", errClass(err))
	}
	if err := db.Migrate(ctx, pool); err != nil {
		pool.Close()
		t.Fatalf("testdb: migrate template: %v", err)
	}
	pool.Close()
	if _, err := admin.Exec(ctx, "ALTER DATABASE "+pgx.Identifier{building}.Sanitize()+" RENAME TO "+pgx.Identifier{tpl}.Sanitize()); err != nil {
		t.Fatalf("testdb: rename template: %s", errClass(err))
	}
}

// errClass keeps connection strings out of test output.
func errClass(err error) string {
	return fmt.Sprintf("%T", err)
}
