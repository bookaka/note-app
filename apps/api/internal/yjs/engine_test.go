package yjs

import (
	"errors"
	"strings"
	"testing"
)

func TestEngineValidate(t *testing.T) {
	e := New()
	for _, name := range fixtureNames {
		_, updates := loadFixture(t, name)
		for i, u := range updates {
			if err := e.Validate(u); err != nil {
				t.Errorf("%s update %d: %v", name, i, err)
			}
		}
	}
	_, updates := loadFixture(t, "formatted-sample")
	if err := e.Validate(updates[0][:len(updates[0])/2]); !errors.Is(err, ErrInvalidUpdate) {
		t.Errorf("a truncated update must be ErrInvalidUpdate, got %v", err)
	}
	if err := e.Validate(make([]byte, MaxUpdateBytes+1)); !errors.Is(err, ErrTooLarge) {
		t.Errorf("an oversized update must be ErrTooLarge, got %v", err)
	}
}

func TestEngineMergeDiffStateVectorAndText(t *testing.T) {
	e := New()
	f, updates := loadFixture(t, "concurrent-same-paragraph")
	merged, err := e.Merge(updates)
	if err != nil {
		t.Fatal(err)
	}
	text, err := e.PlainText(merged, "content")
	if err != nil {
		t.Fatal(err)
	}
	if strings.ReplaceAll(text, "\n", "") != f.Expected.Text {
		t.Errorf("text = %q, want the fixture text %q", text, f.Expected.Text)
	}
	if strings.Count(text, "\n") != 2 {
		t.Errorf("three paragraphs should give two line breaks, got %q", text)
	}

	sv, err := e.StateVector(updates[0])
	if err != nil || len(sv) == 0 {
		t.Fatalf("state vector: %v %v", sv, err)
	}
	diff, err := e.Diff(merged, sv)
	if err != nil {
		t.Fatal(err)
	}
	if len(diff) >= len(merged) {
		t.Errorf("diff (%d) should be smaller than the state (%d)", len(diff), len(merged))
	}
	rebuilt, err := e.Merge([][]byte{updates[0], diff})
	if err != nil {
		t.Fatal(err)
	}
	again, _ := e.PlainText(rebuilt, "content")
	if again != text {
		t.Errorf("base + diff gives %q, want %q", again, text)
	}

	full, err := e.Diff(merged, nil)
	if err != nil || len(full) == 0 {
		t.Errorf("an empty state vector must return the full state, got %d bytes, %v", len(full), err)
	}
}

func TestEnginePlainTextKeepsLinesAndVietnamese(t *testing.T) {
	e := New()
	_, updates := loadFixture(t, "formatted-sample")
	text, err := e.PlainText(updates[0], "content")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"Tiếng Việt: tiêu đề", "Bình thường, đậm, nghiêng và cả hai", "chưa xong"} {
		if !strings.Contains(text, want) {
			t.Errorf("plain text is missing %q:\n%s", want, text)
		}
	}
	if !strings.Contains(text, "\n") {
		t.Error("blocks should be separated by line breaks")
	}
	empty, err := e.PlainText(updates[0], "no-such-fragment")
	if err != nil || empty != "" {
		t.Errorf("an unknown fragment gives empty text, got %q %v", empty, err)
	}
}

func TestEngineMergeNeedsUpdatesAndRejectsGarbage(t *testing.T) {
	e := New()
	if _, err := e.Merge(nil); !errors.Is(err, ErrNoUpdates) {
		t.Errorf("merging nothing must be ErrNoUpdates, got %v", err)
	}
	if _, err := e.Merge([][]byte{{1, 2, 3, 4, 5}}); !errors.Is(err, ErrInvalidUpdate) {
		t.Errorf("merging garbage must be ErrInvalidUpdate, got %v", err)
	}
	if _, err := e.PlainText([]byte{9, 9, 9}, "content"); !errors.Is(err, ErrInvalidUpdate) {
		t.Errorf("text of garbage must be ErrInvalidUpdate, got %v", err)
	}
}

func TestSafelyTurnsPanicsIntoErrors(t *testing.T) {
	err := safely(func() error { panic("library bug") })
	if !errors.Is(err, ErrInvalidUpdate) {
		t.Fatalf("a panic must become ErrInvalidUpdate, got %v", err)
	}
	if strings.Contains(err.Error(), "library bug") {
		t.Errorf("the panic value should not be echoed into the error: %v", err)
	}
	if err := safely(func() error { return nil }); err != nil {
		t.Errorf("no panic, no error, got %v", err)
	}
}

func TestEngineSizeLimits(t *testing.T) {
	e := New()
	big := make([]byte, MaxStateBytes+1)
	if _, err := e.Merge([][]byte{big}); !errors.Is(err, ErrTooLarge) {
		t.Errorf("Merge input over the state limit: %v", err)
	}
	if _, err := e.Diff(big, []byte{1}); !errors.Is(err, ErrTooLarge) {
		t.Errorf("Diff state over the state limit: %v", err)
	}
	if _, err := e.StateVector(big); !errors.Is(err, ErrTooLarge) {
		t.Errorf("StateVector over the state limit: %v", err)
	}
	if _, err := e.PlainText(big, "content"); !errors.Is(err, ErrTooLarge) {
		t.Errorf("PlainText over the state limit: %v", err)
	}
	// A stored state may be bigger than one incoming update, so 5 MiB passes the size check
	// (and is then rejected as garbage, not as too large).
	mid := make([]byte, MaxUpdateBytes+1024)
	if _, err := e.StateVector(mid); errors.Is(err, ErrTooLarge) {
		t.Errorf("a 4 MiB+ state must not be rejected for size: %v", err)
	}
	if err := e.Validate(mid); !errors.Is(err, ErrTooLarge) {
		t.Errorf("an incoming update over 4 MiB must be too large: %v", err)
	}
}

func TestEngineDiffFromMidHistoryAcrossFixtures(t *testing.T) {
	e := New()
	for _, name := range []string{"concurrent-same-paragraph", "deletes-and-image", "same-position-and-overlapping-delete", "emoji-offsets"} {
		t.Run(name, func(t *testing.T) {
			f, updates := loadFixture(t, name)
			full, err := e.Merge(updates)
			if err != nil {
				t.Fatal(err)
			}
			want, _ := e.PlainText(full, "content")
			for cut := 1; cut < len(updates); cut++ {
				known, err := e.Merge(updates[:cut])
				if err != nil {
					t.Fatal(err)
				}
				sv, err := e.StateVector(known)
				if err != nil {
					t.Fatal(err)
				}
				diff, err := e.Diff(full, sv)
				if err != nil {
					t.Fatalf("cut %d: %v", cut, err)
				}
				rebuilt, err := e.Merge([][]byte{known, diff})
				if err != nil {
					t.Fatal(err)
				}
				if got, _ := e.PlainText(rebuilt, "content"); got != want {
					t.Errorf("cut %d: known + diff gives %q, want %q (fixture text %q)", cut, got, want, f.Expected.Text)
				}
			}
		})
	}
}

func TestEngineDiffRejectsAGarbageStateVector(t *testing.T) {
	e := New()
	_, updates := loadFixture(t, "formatted-sample")
	if _, err := e.Diff(updates[0], []byte{0xff, 0xff, 0xff}); !errors.Is(err, ErrInvalidUpdate) {
		t.Errorf("garbage state vector: %v", err)
	}
	full, err := e.Diff(updates[0], nil)
	if err != nil || len(full) != len(updates[0]) {
		t.Fatalf("empty state vector must return the whole state: %v", err)
	}
	full[0] ^= 0xff
	if updates[0][0] == full[0] {
		t.Error("the returned full state must be a copy, not the caller's slice")
	}
}

func TestEngineIsSafeForConcurrentUse(t *testing.T) {
	e := New()
	_, updates := loadFixture(t, "concurrent-same-paragraph")
	done := make(chan struct{})
	for i := 0; i < 8; i++ {
		go func() {
			defer func() { done <- struct{}{} }()
			for j := 0; j < 20; j++ {
				merged, err := e.Merge(updates)
				if err != nil {
					t.Error(err)
					return
				}
				if _, err := e.PlainText(merged, "content"); err != nil {
					t.Error(err)
					return
				}
			}
		}()
	}
	for i := 0; i < 8; i++ {
		<-done
	}
}

func TestValidateAcceptedUpdatesAlsoMerge(t *testing.T) {
	e := New()
	for _, name := range fixtureNames {
		_, updates := loadFixture(t, name)
		for _, u := range updates {
			if err := e.Validate(u); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
		}
		if _, err := e.Merge(updates); err != nil {
			t.Errorf("%s: validated updates failed to merge: %v", name, err)
		}
	}
}
