// Command migsum records new migration files in internal/db/migrations.sum. It is append-only:
// it refuses to change or drop an entry that is already recorded. Run it from apps/api.
package main

import (
	"fmt"
	"os"
	"path/filepath"

	"note/api/internal/db"
)

func fail(err error) {
	fmt.Fprintln(os.Stderr, err)
	os.Exit(1)
}

func main() {
	dir := filepath.Join("internal", "db")
	manifestPath := filepath.Join(dir, db.ManifestFile)
	existing := db.Manifest{}
	if f, err := os.Open(manifestPath); err == nil {
		parsed, perr := db.ParseManifest(f)
		f.Close()
		if perr != nil {
			fail(perr)
		}
		existing = parsed
	}
	actual, err := db.HashFiles(os.DirFS(dir), "migrations")
	if err != nil {
		fail(err)
	}
	next, err := db.Extend(existing, actual)
	if err != nil {
		fail(err)
	}
	if err := os.WriteFile(manifestPath, []byte(next.String()), 0o644); err != nil {
		fail(err)
	}
	fmt.Printf("migsum: %d migration(s) recorded\n", len(next))
}
