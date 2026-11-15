package db

import (
	"context"
	"embed"
	"fmt"
	"io/fs"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/lock"
)

//go:embed migrations/*.sql migrations.sum
var files embed.FS

// ManifestFile is the committed manifest next to the migrations.
const ManifestFile = "migrations.sum"

// CheckEmbedded verifies that the embedded migration files match the committed manifest and are
// named correctly.
func CheckEmbedded() error {
	raw, err := files.Open(ManifestFile)
	if err != nil {
		return fmt.Errorf("open %s: %w", ManifestFile, err)
	}
	defer raw.Close()
	manifest, err := ParseManifest(raw)
	if err != nil {
		return err
	}
	actual, err := HashFiles(files, "migrations")
	if err != nil {
		return err
	}
	if err := ValidateNames(actual); err != nil {
		return err
	}
	return Verify(manifest, actual)
}

// Migrate checks the manifest, then compares the files with the hashes recorded in the database
// when each migration was first applied (so an edited applied migration is caught even if the
// manifest was regenerated), applies pending migrations, and records the hashes of new ones.
func Migrate(ctx context.Context, pool *pgxpool.Pool) error {
	if err := CheckEmbedded(); err != nil {
		return err
	}
	actual, err := HashFiles(files, "migrations")
	if err != nil {
		return err
	}
	if _, err := pool.Exec(ctx, `CREATE TABLE IF NOT EXISTS schema_migration_hashes (
		name text PRIMARY KEY, sha256 text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now())`); err != nil {
		return fmt.Errorf("migrations: %w", err)
	}
	if err := verifyRecorded(ctx, pool, actual); err != nil {
		return err
	}

	sub, err := fs.Sub(files, "migrations")
	if err != nil {
		return err
	}
	sqlDB := stdlib.OpenDBFromPool(pool)
	defer sqlDB.Close()
	locker, err := lock.NewPostgresSessionLocker()
	if err != nil {
		return fmt.Errorf("migrations: %w", err)
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, sqlDB, sub, goose.WithSessionLocker(locker))
	if err != nil {
		return fmt.Errorf("migrations: %w", err)
	}
	if _, err := provider.Up(ctx); err != nil {
		return fmt.Errorf("migrations: %w", err)
	}
	return recordHashes(ctx, pool, actual)
}

// verifyRecorded fails if a migration that was recorded as applied now has different content.
func verifyRecorded(ctx context.Context, pool *pgxpool.Pool, actual Manifest) error {
	rows, err := pool.Query(ctx, "SELECT name, sha256 FROM schema_migration_hashes")
	if err != nil {
		return fmt.Errorf("migrations: %w", err)
	}
	defer rows.Close()
	var problems []string
	for rows.Next() {
		var name, hash string
		if err := rows.Scan(&name, &hash); err != nil {
			return fmt.Errorf("migrations: %w", err)
		}
		if got, ok := actual[name]; !ok {
			problems = append(problems, fmt.Sprintf("%s: applied to this database but the file is gone", name))
		} else if got != hash {
			problems = append(problems, fmt.Sprintf("%s: edited after it was applied to this database (add a new migration instead)", name))
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("migrations: %w", err)
	}
	if len(problems) > 0 {
		sort.Strings(problems)
		return fmt.Errorf("migration check:\n%s", strings.Join(problems, "\n"))
	}
	return nil
}

func recordHashes(ctx context.Context, pool *pgxpool.Pool, actual Manifest) error {
	for name, hash := range actual {
		if _, err := pool.Exec(ctx,
			"INSERT INTO schema_migration_hashes (name, sha256) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING",
			name, hash); err != nil {
			return fmt.Errorf("migrations: %w", err)
		}
	}
	return nil
}

// ManifestText returns the manifest text for the embedded files (used to name test templates).
func ManifestText() (string, error) {
	actual, err := HashFiles(files, "migrations")
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(actual.String()), nil
}
