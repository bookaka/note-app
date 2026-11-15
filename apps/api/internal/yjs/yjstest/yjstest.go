// Package yjstest loads the real editor updates in internal/yjs/testdata for tests of other packages.
package yjstest

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// Updates returns the updates of the named fixture (for example "concurrent-same-paragraph"),
// decoded, in the order the editor produced them.
func Updates(t testing.TB, name string) [][]byte {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("yjstest: cannot find the testdata folder")
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "testdata", name+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Updates  []string `json:"updates"`
		Expected struct {
			Text string `json:"text"`
		} `json:"expected"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	out := make([][]byte, 0, len(f.Updates))
	for _, u := range f.Updates {
		b, err := base64.StdEncoding.DecodeString(u)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, b)
	}
	return out
}

// Text returns the expected plain text of the named fixture.
func Text(t testing.TB, name string) string {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "testdata", name+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Expected struct {
			Text string `json:"text"`
		} `json:"expected"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	return f.Expected.Text
}
