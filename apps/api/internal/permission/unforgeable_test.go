package permission_test

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// A Granted, a FolderGranted or a Scope must not be buildable outside the package with a value that says "valid".
// This test compiles a small program that tries, and requires the compiler to refuse.
func TestOutsideCodeCannotForgeAGrantOrAScope(t *testing.T) {
	if testing.Short() {
		t.Skip("compiles a program")
	}
	dir := filepath.Join("testdata", "forge")
	for name, source := range map[string]string{
		"granted": `package main

import "note/api/internal/permission"

func main() { _ = permission.Granted{ok: true} }
`,
		"foldergranted": `package main

import "note/api/internal/permission"

func main() { _ = permission.FolderGranted{ok: true} }
`,
		"scope": `package main

import "note/api/internal/permission"

func main() { _ = permission.Scope{ok: true} }
`,
	} {
		t.Run(name, func(t *testing.T) {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				t.Fatal(err)
			}
			file := filepath.Join(dir, "main.go")
			if err := os.WriteFile(file, []byte(source), 0o644); err != nil {
				t.Fatal(err)
			}
			defer os.RemoveAll(dir)
			cmd := exec.Command("go", "build", "-o", os.DevNull, "./"+filepath.ToSlash(dir))
			out, err := cmd.CombinedOutput()
			if err == nil {
				t.Fatal("the compiler accepted a forged value: the fields must be unexported")
			}
			if !strings.Contains(string(out), "unknown field") && !strings.Contains(string(out), "cannot refer to unexported") {
				t.Errorf("it failed, but not for the expected reason:\n%s", out)
			}
		})
	}
}
