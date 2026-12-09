package mdnote

import (
	"encoding/base64"
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"note/api/internal/yjs"
)

var update = flag.Bool("update", false, "rewrite testdata/cases/*.update")

// TestCases writes each testdata/cases/NAME.md as a note body. The files NAME.update (base64) are
// read by apps/mobile/editor-web/mdnote-go.test.ts, which opens them with the editor's own schema
// and checks the result equals what the editor makes from the same Markdown. Run with -update to
// rewrite them after a change.
func TestCases(t *testing.T) {
	files, _ := filepath.Glob("testdata/cases/*.md")
	if len(files) == 0 {
		t.Fatal("no cases")
	}
	for _, f := range files {
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		up, err := ToUpdate(string(src))
		if err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		if len(up) < 10 {
			t.Fatalf("%s: empty update", f)
		}
		out := strings.TrimSuffix(f, ".md") + ".update"
		enc := base64.StdEncoding.EncodeToString(up)
		if *update {
			if err := os.WriteFile(out, []byte(enc+"\n"), 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		// The bytes differ on every run (each document gets its own random client id), so only
		// the presence of the committed file is checked here; the TypeScript test reads its content.
		if _, err := os.Stat(out); err != nil {
			t.Errorf("%s missing: run go test -update (%v)", out, err)
		}
	}
}

func TestEdgeInputs(t *testing.T) {
	deep := strings.Repeat("> ", 200) + "x"
	for name, md := range map[string]string{
		"empty":        "",
		"only spaces":  "   \n" + "\n  ",
		"deep quotes":  deep,
		"unclosed":     "<details>\n<summary>x</summary>\n\nno end",
		"bad utf8":     "a" + string([]byte{0xff}) + "b",
		"huge heading": "# " + strings.Repeat("é", 50000),
	} {
		up, err := ToUpdate(md)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if err := yjs.New().Validate(up); err != nil {
			t.Errorf("%s: the engine refuses the update: %v", name, err)
		}
	}
	if _, err := ToUpdate(strings.Repeat("a", MaxMarkdownBytes+1)); err != ErrTooLarge {
		t.Errorf("oversize: got %v", err)
	}
}

// Nested toggles are read as toggles inside toggles. (The editor's own Markdown reader stops at the
// first closing tag, so this is a case for Go alone and not one of the shared testdata cases.)
func TestNestedToggles(t *testing.T) {
	nl := string(rune(10))
	blocks := parse("<details>"+nl+"<summary>Out</summary>"+nl+nl+"<details>"+nl+"<summary>In</summary>"+nl+nl+"deep"+nl+nl+"</details>"+nl+nl+"</details>", 0)
	if len(blocks) != 1 || blocks[0].name != "details" {
		t.Fatalf("outer: %+v", blocks)
	}
	content := blocks[0].blocks[1]
	if content.name != "detailsContent" || len(content.blocks) != 1 || content.blocks[0].name != "details" {
		t.Fatalf("inner toggle not inside the outer content: %+v", content.blocks)
	}
}

func readCase(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "cases", name+".md"))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
