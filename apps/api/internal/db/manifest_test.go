package db

import (
	"strings"
	"testing"
	"testing/fstest"
)

func fsWith(files map[string]string) fstest.MapFS {
	m := fstest.MapFS{}
	for name, content := range files {
		m["migrations/"+name] = &fstest.MapFile{Data: []byte(content)}
	}
	return m
}

func TestHashFilesOnlyHashesSQL(t *testing.T) {
	got, err := HashFiles(fsWith(map[string]string{"0001_a.sql": "select 1;", "notes.txt": "x"}), "migrations")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got["0001_a.sql"] == "" {
		t.Fatalf("unexpected manifest: %v", got)
	}
}

func TestVerifyAcceptsMatchingManifest(t *testing.T) {
	actual, _ := HashFiles(fsWith(map[string]string{"0001_a.sql": "select 1;"}), "migrations")
	if err := Verify(actual, actual); err != nil {
		t.Fatal(err)
	}
}

func TestVerifyRejectsAnEditedMigration(t *testing.T) {
	before, _ := HashFiles(fsWith(map[string]string{"0001_a.sql": "select 1;"}), "migrations")
	after, _ := HashFiles(fsWith(map[string]string{"0001_a.sql": "select 2;"}), "migrations")
	err := Verify(before, after)
	if err == nil || !strings.Contains(err.Error(), "0001_a.sql") {
		t.Fatalf("expected an error naming the edited file, got %v", err)
	}
}

func TestVerifyRejectsAFileMissingFromTheManifest(t *testing.T) {
	manifest, _ := HashFiles(fsWith(map[string]string{"0001_a.sql": "select 1;"}), "migrations")
	actual, _ := HashFiles(fsWith(map[string]string{"0001_a.sql": "select 1;", "0002_b.sql": "select 2;"}), "migrations")
	err := Verify(manifest, actual)
	if err == nil || !strings.Contains(err.Error(), "0002_b.sql") {
		t.Fatalf("expected an error naming the new file, got %v", err)
	}
}

func TestVerifyRejectsAManifestEntryWithoutAFile(t *testing.T) {
	manifest, _ := HashFiles(fsWith(map[string]string{"0001_a.sql": "select 1;", "0002_b.sql": "select 2;"}), "migrations")
	actual, _ := HashFiles(fsWith(map[string]string{"0001_a.sql": "select 1;"}), "migrations")
	err := Verify(manifest, actual)
	if err == nil || !strings.Contains(err.Error(), "0002_b.sql") {
		t.Fatalf("expected an error naming the removed file, got %v", err)
	}
}

func TestExtendIsAppendOnly(t *testing.T) {
	existing, _ := HashFiles(fsWith(map[string]string{"0001_a.sql": "select 1;"}), "migrations")
	grown, _ := HashFiles(fsWith(map[string]string{"0001_a.sql": "select 1;", "0002_b.sql": "select 2;"}), "migrations")
	next, err := Extend(existing, grown)
	if err != nil || len(next) != 2 {
		t.Fatalf("extend failed: %v %v", next, err)
	}
	edited, _ := HashFiles(fsWith(map[string]string{"0001_a.sql": "select 99;"}), "migrations")
	if _, err := Extend(existing, edited); err == nil {
		t.Fatal("Extend must refuse to change the hash of an existing migration")
	}
	removed, _ := HashFiles(fsWith(map[string]string{"0002_b.sql": "select 2;"}), "migrations")
	if _, err := Extend(existing, removed); err == nil {
		t.Fatal("Extend must refuse to drop an existing migration")
	}
}

func TestManifestRoundTrip(t *testing.T) {
	m, _ := HashFiles(fsWith(map[string]string{"0001_a.sql": "select 1;", "0002_b.sql": "select 2;"}), "migrations")
	parsed, err := ParseManifest(strings.NewReader(m.String()))
	if err != nil || len(parsed) != 2 || Verify(m, parsed) != nil {
		t.Fatalf("round trip failed: %v %v", parsed, err)
	}
	if _, err := ParseManifest(strings.NewReader("not a manifest line")); err == nil {
		t.Fatal("expected a parse error")
	}
}

func TestEmbeddedMigrationsMatchTheCommittedManifest(t *testing.T) {
	if err := CheckEmbedded(); err != nil {
		t.Fatal(err)
	}
}

func TestValidateNames(t *testing.T) {
	ok, _ := HashFiles(fsWith(map[string]string{"0001_a.sql": "x", "0002_b_c.sql": "y"}), "migrations")
	if err := ValidateNames(ok); err != nil {
		t.Fatalf("valid names rejected: %v", err)
	}
	bad, _ := HashFiles(fsWith(map[string]string{"a.sql": "x"}), "migrations")
	if err := ValidateNames(bad); err == nil {
		t.Fatal("a name without a version prefix must be rejected")
	}
	dup, _ := HashFiles(fsWith(map[string]string{"0002_a.sql": "x", "0002_b.sql": "y"}), "migrations")
	if err := ValidateNames(dup); err == nil || !strings.Contains(err.Error(), "0002") {
		t.Fatalf("a duplicate version must be rejected, got %v", err)
	}
}
