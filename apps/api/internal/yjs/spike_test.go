package yjs

// Spike S1 (task T7): can a pure-Go Yjs port (candidate: github.com/Deln0r/ygo) read the updates
// the real editor produces, merge them, diff them and validate them, with the same results as JS
// Yjs? Reference results come from the JS side (fixtures' "expected") and a Node script that
// reads what Go produced (verify-go-output.ts).

import (
	"encoding/base64"
	"encoding/json"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	ygo "github.com/Deln0r/ygo"
)

const fragmentName = "content"

type fixture struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Updates     []string `json:"updates"`
	Expected    struct {
		Text        string          `json:"text"`
		ProseMirror json.RawMessage `json:"prosemirror"`
	} `json:"expected"`
}

func loadFixture(t testing.TB, name string) (fixture, [][]byte) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", name+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var f fixture
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	updates := make([][]byte, len(f.Updates))
	for i, u := range f.Updates {
		b, err := base64.StdEncoding.DecodeString(u)
		if err != nil {
			t.Fatal(err)
		}
		updates[i] = b
	}
	return f, updates
}

var fixtureNames = []string{
	"formatted-sample", "concurrent-same-paragraph", "deletes-and-image",
	"large-note", "same-position-and-overlapping-delete", "typing-history", "emoji-offsets",
}

// signature is what we compare between Go and the JS reference: the sequence of element names
// (depth first, text nodes excluded) and the concatenated text.
type signature struct {
	Names []string
	Text  string
}

func goSignature(d *ygo.Doc) signature {
	txn := d.WriteTxn()
	frag := ygo.XmlFragmentIn(txn, fragmentName)
	var sig signature
	var walk func(children func(fn func(idx uint64, child any) bool))
	walk = func(children func(fn func(idx uint64, child any) bool)) {
		children(func(_ uint64, child any) bool {
			switch node := child.(type) {
			case *ygo.XmlElement:
				sig.Names = append(sig.Names, node.NodeName())
				walk(node.Range)
			case *ygo.XmlText:
				var b strings.Builder
				for _, op := range node.ToDelta() {
					b.WriteString(op.Insert)
				}
				sig.Text += b.String()
			}
			return true
		})
	}
	walk(frag.Range)
	txn.Commit()
	return sig
}

func jsSignature(t testing.TB, raw json.RawMessage) signature {
	t.Helper()
	var root map[string]any
	if err := json.Unmarshal(raw, &root); err != nil {
		t.Fatal(err)
	}
	var sig signature
	var walk func(n map[string]any)
	walk = func(n map[string]any) {
		kind, _ := n["type"].(string)
		if kind == "text" {
			s, _ := n["text"].(string)
			sig.Text += s
			return
		}
		if kind != "doc" {
			sig.Names = append(sig.Names, kind)
		}
		children, _ := n["content"].([]any)
		for _, c := range children {
			if m, ok := c.(map[string]any); ok {
				walk(m)
			}
		}
	}
	walk(root)
	return sig
}

func apply(t testing.TB, d *ygo.Doc, updates ...[]byte) {
	t.Helper()
	for i, u := range updates {
		if err := ygo.ApplyUpdate(d, u); err != nil {
			t.Fatalf("apply update %d: %v", i, err)
		}
	}
}

func docFrom(t testing.TB, updates ...[]byte) *ygo.Doc {
	t.Helper()
	d := ygo.NewDoc()
	apply(t, d, updates...)
	return d
}

func TestS1_GoReadsEveryEditorFixtureLikeJS(t *testing.T) {
	for _, name := range fixtureNames {
		t.Run(name, func(t *testing.T) {
			f, updates := loadFixture(t, name)
			got := goSignature(docFrom(t, updates...))
			want := jsSignature(t, f.Expected.ProseMirror)
			if !reflect.DeepEqual(got.Names, want.Names) {
				t.Errorf("element names differ\n go: %v\n js: %v", head(got.Names), head(want.Names))
			}
			if got.Text != want.Text || got.Text != f.Expected.Text {
				t.Errorf("text differs (go %d chars, js %d chars)", len(got.Text), len(f.Expected.Text))
			}
		})
	}
}

func head(s []string) []string {
	if len(s) > 12 {
		return s[:12]
	}
	return s
}

func TestS1_MergeEqualsApplyingEverythingAndKeepsTheDocument(t *testing.T) {
	for _, name := range fixtureNames {
		t.Run(name, func(t *testing.T) {
			f, updates := loadFixture(t, name)
			merged, err := ygo.MergeUpdates(updates)
			if err != nil {
				t.Fatal(err)
			}
			fromMerged := goSignature(docFrom(t, merged))
			fromAll := goSignature(docFrom(t, updates...))
			if !reflect.DeepEqual(fromMerged, fromAll) {
				t.Error("merged update gives a different document than applying the updates one by one")
			}
			if fromMerged.Text != f.Expected.Text {
				t.Error("merged update gives different text than the JS reference")
			}
		})
	}
}

func TestS1_DeliveryOrderDoesNotChangeTheResult(t *testing.T) {
	for _, name := range []string{"concurrent-same-paragraph", "same-position-and-overlapping-delete"} {
		t.Run(name, func(t *testing.T) {
			f, updates := loadFixture(t, name)
			want := jsSignature(t, f.Expected.ProseMirror)
			orders := [][]int{{0, 1, 2}, {0, 2, 1}, {1, 2, 0}, {2, 1, 0}}
			if len(updates) == 4 {
				orders = [][]int{{0, 1, 2, 3}, {0, 3, 2, 1}, {3, 2, 1, 0}, {2, 0, 3, 1}}
			}
			for _, order := range orders {
				d := ygo.NewDoc()
				for _, i := range order {
					if err := ygo.ApplyUpdate(d, updates[i]); err != nil {
						t.Fatalf("order %v: %v", order, err)
					}
				}
				if got := goSignature(d); !reflect.DeepEqual(got, want) {
					t.Errorf("order %v gives a different result", order)
				}
			}
		})
	}
}

func TestS1_DiffGivesExactlyWhatAClientLacks(t *testing.T) {
	_, updates := loadFixture(t, "concurrent-same-paragraph")
	base := updates[0]
	merged, err := ygo.MergeUpdates(updates)
	if err != nil {
		t.Fatal(err)
	}
	sv, err := ygo.EncodeStateVectorFromUpdate(base)
	if err != nil {
		t.Fatal(err)
	}
	diff, err := ygo.DiffUpdate(merged, sv)
	if err != nil {
		t.Fatal(err)
	}
	if len(diff) >= len(merged) {
		t.Errorf("diff (%d bytes) should be smaller than the full state (%d bytes)", len(diff), len(merged))
	}
	got := goSignature(docFrom(t, base, diff))
	want := goSignature(docFrom(t, updates...))
	if !reflect.DeepEqual(got, want) {
		t.Error("base + diff is not the full document")
	}
}

func TestS1_ValidateAcceptsRealUpdatesAndRejectsGarbageWithoutPanicking(t *testing.T) {
	for _, name := range fixtureNames {
		_, updates := loadFixture(t, name)
		for i, u := range updates {
			if err := ygo.ValidateUpdate(u); err != nil {
				t.Errorf("%s update %d rejected: %v", name, i, err)
			}
		}
	}
	_, updates := loadFixture(t, "formatted-sample")
	good := updates[0]
	rng := rand.New(rand.NewSource(7))
	samples := [][]byte{nil, {}, good[:len(good)/2], good[:1], append(append([]byte{}, good...), 0xff, 0x01)}
	for i := 0; i < 200; i++ {
		junk := make([]byte, rng.Intn(300))
		rng.Read(junk)
		samples = append(samples, junk)
	}
	var acceptedNonEmpty int
	for i, s := range samples {
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Errorf("sample %d: ValidateUpdate panicked: %v", i, r)
				}
			}()
			if err := ygo.ValidateUpdate(s); err == nil && len(s) > 0 {
				acceptedNonEmpty++
			}
		}()
	}
	// Empty input is a valid (empty) update in Yjs; nothing else may be accepted.
	if acceptedNonEmpty != 0 {
		t.Errorf("%d of %d non-empty garbage samples were accepted", acceptedNonEmpty, len(samples))
	}
	// Applying garbage must not panic either.
	for i, s := range samples {
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Errorf("sample %d: ApplyUpdate panicked: %v", i, r)
				}
			}()
			_ = ygo.ApplyUpdate(ygo.NewDoc(), s)
		}()
	}
}

func TestS1_PerformanceOnTheLargeNote(t *testing.T) {
	_, updates := loadFixture(t, "large-note")
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)

	start := time.Now()
	d := docFrom(t, updates...)
	applyTime := time.Since(start)

	start = time.Now()
	merged, err := ygo.MergeUpdates(updates)
	if err != nil {
		t.Fatal(err)
	}
	mergeTime := time.Since(start)

	start = time.Now()
	snapshot := ygo.EncodeStateAsUpdate(d)
	encodeTime := time.Since(start)

	start = time.Now()
	if err := ygo.ValidateUpdate(updates[0]); err != nil {
		t.Fatal(err)
	}
	validateTime := time.Since(start)

	start = time.Now()
	_ = goSignature(d)
	readTime := time.Since(start)

	runtime.ReadMemStats(&after)
	heapMB := float64(after.TotalAlloc-before.TotalAlloc) / (1 << 20)
	t.Logf("large note (%d bytes): apply %v, merge %v (%d bytes), encode %v (%d bytes), validate %v, read %v, allocated %.1f MB",
		len(updates[0]), applyTime, mergeTime, len(merged), encodeTime, len(snapshot), validateTime, readTime, heapMB)

	total := applyTime + mergeTime + encodeTime + validateTime + readTime
	if total > 5*time.Second {
		t.Errorf("large-note operations took %v, limit is 5s", total)
	}
	if heapMB > 512 {
		t.Errorf("large-note operations allocated %.0f MB, limit is 512 MB", heapMB)
	}
}

func TestS1_ValidateCostPerSmallUpdate(t *testing.T) {
	_, updates := loadFixture(t, "typing-history")
	start := time.Now()
	for _, u := range updates {
		if err := ygo.ValidateUpdate(u); err != nil {
			t.Fatal(err)
		}
	}
	perUpdate := time.Since(start) / time.Duration(len(updates))
	t.Logf("validate: %d small updates, %v per update", len(updates), perUpdate)
	if perUpdate > 5*time.Millisecond {
		t.Errorf("validate costs %v per small update, expected well under 5ms", perUpdate)
	}

	start = time.Now()
	merged, err := ygo.MergeUpdates(updates)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("merge of %d small updates: %v -> %d bytes", len(updates), time.Since(start), len(merged))
}

// TestS1_GoOutputReadsBackInJS writes what Go produced (merged update, re-encoded snapshot, and
// a diff) and has Node + real Yjs read it, comparing with the JS reference document.
func TestS1_GoOutputReadsBackInJS(t *testing.T) {
	root, err := filepath.Abs(filepath.Join("..", "..", "..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	tsx := filepath.Join(root, "node_modules", "tsx", "dist", "cli.mjs")
	script := filepath.Join(root, "apps", "mobile", "src", "yjs-fixtures", "verify-go-output.ts")
	if _, err := os.Stat(tsx); err != nil {
		t.Skip("node_modules/tsx is not installed; run pnpm install")
	}
	out := t.TempDir()
	for _, name := range fixtureNames {
		_, updates := loadFixture(t, name)
		merged, err := ygo.MergeUpdates(updates)
		if err != nil {
			t.Fatal(err)
		}
		d := docFrom(t, updates...)
		record := map[string]string{
			"merged":   base64.StdEncoding.EncodeToString(merged),
			"snapshot": base64.StdEncoding.EncodeToString(ygo.EncodeStateAsUpdate(d)),
		}
		if name == "concurrent-same-paragraph" {
			sv, _ := ygo.EncodeStateVectorFromUpdate(updates[0])
			diff, err := ygo.DiffUpdate(merged, sv)
			if err != nil {
				t.Fatal(err)
			}
			record["base"] = base64.StdEncoding.EncodeToString(updates[0])
			record["diff"] = base64.StdEncoding.EncodeToString(diff)
		}
		raw, _ := json.Marshal(record)
		if err := os.WriteFile(filepath.Join(out, name+".json"), raw, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	cmd := exec.Command("node", tsx, script, out, filepath.Join("testdata"))
	cmd.Dir = filepath.Join(root, "apps", "api", "internal", "yjs")
	output, err := cmd.CombinedOutput()
	t.Logf("node verify output:\n%s", output)
	if err != nil {
		t.Fatalf("JS could not read Go's output the same way: %v", err)
	}
	if !strings.Contains(string(output), "ALL OK") {
		t.Fatal("unexpected verify output")
	}
}
