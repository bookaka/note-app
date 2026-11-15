package db

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"path"
	"regexp"
	"sort"
	"strings"
)

// Manifest maps a migration file name to the hex SHA-256 of its content. It is committed as
// migrations.sum and may only grow: an applied migration is never edited.
type Manifest map[string]string

// HashFiles hashes every *.sql file directly inside dir.
func HashFiles(fsys fs.FS, dir string) (Manifest, error) {
	entries, err := fs.ReadDir(fsys, dir)
	if err != nil {
		return nil, err
	}
	m := Manifest{}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".sql") {
			continue
		}
		data, err := fs.ReadFile(fsys, path.Join(dir, entry.Name()))
		if err != nil {
			return nil, err
		}
		sum := sha256.Sum256(data)
		m[entry.Name()] = hex.EncodeToString(sum[:])
	}
	return m, nil
}

// String renders the manifest as sorted "<hash>  <name>" lines.
func (m Manifest) String() string {
	names := make([]string, 0, len(m))
	for name := range m {
		names = append(names, name)
	}
	sort.Strings(names)
	var b strings.Builder
	for _, name := range names {
		fmt.Fprintf(&b, "%s  %s\n", m[name], name)
	}
	return b.String()
}

// ParseManifest reads the "<hash>  <name>" format.
func ParseManifest(r io.Reader) (Manifest, error) {
	m := Manifest{}
	scanner := bufio.NewScanner(r)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		hash, name, ok := strings.Cut(line, "  ")
		if !ok || len(hash) != 64 || strings.TrimSpace(name) == "" {
			return nil, fmt.Errorf("migrations.sum: bad line %q", line)
		}
		m[strings.TrimSpace(name)] = hash
	}
	return m, scanner.Err()
}

// Verify checks that the committed manifest and the actual files agree exactly.
func Verify(manifest, actual Manifest) error {
	var problems []string
	for name, hash := range manifest {
		got, ok := actual[name]
		switch {
		case !ok:
			problems = append(problems, fmt.Sprintf("%s: listed in migrations.sum but the file is missing", name))
		case got != hash:
			problems = append(problems, fmt.Sprintf("%s: content changed after it was recorded (applied migrations are never edited; add a new migration)", name))
		}
	}
	for name := range actual {
		if _, ok := manifest[name]; !ok {
			problems = append(problems, fmt.Sprintf("%s: not in migrations.sum (run go run ./cmd/migsum)", name))
		}
	}
	if len(problems) == 0 {
		return nil
	}
	sort.Strings(problems)
	return fmt.Errorf("migration manifest mismatch:\n%s", strings.Join(problems, "\n"))
}

// Extend returns existing plus any new files in actual. It refuses to change or drop an entry.
func Extend(existing, actual Manifest) (Manifest, error) {
	next := Manifest{}
	for name, hash := range existing {
		got, ok := actual[name]
		if !ok {
			return nil, fmt.Errorf("%s: recorded migration was removed (applied migrations are never deleted)", name)
		}
		if got != hash {
			return nil, fmt.Errorf("%s: recorded migration was edited (applied migrations are never edited; add a new one)", name)
		}
		next[name] = hash
	}
	for name, hash := range actual {
		if _, ok := next[name]; !ok {
			next[name] = hash
		}
	}
	return next, nil
}

var nameShape = regexp.MustCompile(`^(\d{4})_[a-z0-9_]+\.sql$`)

// ValidateNames requires every migration to be named NNNN_name.sql with a unique version.
func ValidateNames(m Manifest) error {
	seen := map[string]string{}
	var problems []string
	for name := range m {
		match := nameShape.FindStringSubmatch(name)
		if match == nil {
			problems = append(problems, fmt.Sprintf("%s: migration names must look like 0001_name.sql", name))
			continue
		}
		if other, dup := seen[match[1]]; dup {
			problems = append(problems, fmt.Sprintf("%s and %s share the version %s", other, name, match[1]))
		}
		seen[match[1]] = name
	}
	if len(problems) == 0 {
		return nil
	}
	sort.Strings(problems)
	return fmt.Errorf("migration names:\n%s", strings.Join(problems, "\n"))
}
