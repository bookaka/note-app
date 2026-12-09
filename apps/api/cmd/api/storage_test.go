package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestStorageCheckOnFiles(t *testing.T) {
	t.Setenv("ATTACHMENTS_STORE", "")
	t.Setenv("ATTACHMENTS_DIR", t.TempDir())
	var out, errOut bytes.Buffer
	if code := runStorageCheck(nil, &out, &errOut); code != 0 {
		t.Fatalf("exit %d: %s %s", code, out.String(), errOut.String())
	}
	if !strings.Contains(out.String(), "the store works") {
		t.Errorf("output: %q", out.String())
	}
}

func TestStorageCheckR2NamesWhatIsMissing(t *testing.T) {
	t.Setenv("ATTACHMENTS_STORE", "r2")
	for _, k := range []string{"R2_ACCOUNT_ID", "R2_ENDPOINT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"} {
		t.Setenv(k, "")
	}
	var out, errOut bytes.Buffer
	if code := runStorageCheck(nil, &out, &errOut); code != 2 {
		t.Fatalf("exit %d, want 2", code)
	}
	if !strings.Contains(errOut.String(), "R2_BUCKET") {
		t.Errorf("stderr: %q", errOut.String())
	}
}

func TestStorageCheckR2UnreachableFailsWithoutShowingKeys(t *testing.T) {
	t.Setenv("ATTACHMENTS_STORE", "r2")
	t.Setenv("ATTACHMENTS_DIR", t.TempDir())
	t.Setenv("R2_ENDPOINT", "http://127.0.0.1:1") // nothing listens there
	t.Setenv("R2_BUCKET", "media")
	t.Setenv("R2_ACCESS_KEY_ID", "AKIDVISIBLE")
	t.Setenv("R2_SECRET_ACCESS_KEY", "SECRETVISIBLE")
	var out, errOut bytes.Buffer
	if code := runStorageCheck(nil, &out, &errOut); code != 1 {
		t.Fatalf("exit %d, want 1: %s %s", code, out.String(), errOut.String())
	}
	all := out.String() + errOut.String()
	if strings.Contains(all, "AKIDVISIBLE") || strings.Contains(all, "SECRETVISIBLE") {
		t.Errorf("a key was printed: %q", all)
	}
}

func TestStorageCheckTakesNoArguments(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := runStorageCheck([]string{"x"}, &out, &errOut); code != 2 {
		t.Fatalf("exit %d, want 2", code)
	}
}
