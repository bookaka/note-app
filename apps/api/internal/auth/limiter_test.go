package auth

import (
	"strings"
	"testing"
	"time"
)

func TestLimiterAllowsMaxPerWindowPerKey(t *testing.T) {
	clock := &fakeClock{now: time.Date(2026, 11, 4, 12, 0, 0, 0, time.UTC)}
	l := NewLimiter(clock.Now, 3, time.Minute)
	for i := 0; i < 3; i++ {
		if l.Allow("a") != 0 {
			t.Fatalf("call %d should be allowed", i+1)
		}
	}
	if wait := l.Allow("a"); wait <= 0 || wait > time.Minute {
		t.Errorf("the 4th call must be refused with a wait up to a minute, got %v", wait)
	}
	if l.Allow("b") != 0 {
		t.Error("another key has its own budget")
	}
	clock.Advance(61 * time.Second)
	if l.Allow("a") != 0 {
		t.Error("a new window starts after a minute")
	}
}

func TestLimiterKeysAndMemoryAreBounded(t *testing.T) {
	clock := &fakeClock{now: time.Now()}
	l := NewLimiter(clock.Now, 1, time.Hour)
	l.Allow(strings.Repeat("k", 100_000))
	for k := range l.m {
		if len(k) > 128 {
			t.Errorf("a %d-byte key is stored", len(k))
		}
	}
	for i := 0; i < 30_000; i++ {
		l.Allow(strings.Repeat("x", 5) + string(rune(i%1000)) + string(rune(i/1000)))
	}
	if len(l.m) > maxLimiterEntries {
		t.Errorf("entries = %d, the table must stay bounded", len(l.m))
	}
}
