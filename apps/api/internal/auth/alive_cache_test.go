package auth

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// aliveStub is a Sessions whose Alive answers from a table and counts its calls; the other
// methods are not used by the cache.
type aliveStub struct {
	Sessions
	mu    sync.Mutex
	users map[string]string // session id -> user id
	err   error
	calls atomic.Int32
	// block, when set, is waited on inside Alive (after the answer is read), so a test can act
	// while a lookup is in flight.
	block  chan struct{}
	inside chan struct{}
}

func (s *aliveStub) Alive(_ context.Context, sessionID string) (string, error) {
	s.calls.Add(1)
	s.mu.Lock()
	userID, ok := s.users[sessionID]
	err := s.err
	block, inside := s.block, s.inside
	s.mu.Unlock()
	if block != nil {
		inside <- struct{}{}
		<-block
	}
	if err != nil {
		return "", err
	}
	if !ok {
		return "", ErrNoSession
	}
	return userID, nil
}

func (s *aliveStub) end(sessionID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.users, sessionID)
}

type cacheClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *cacheClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *cacheClock) advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

func newCacheAt(store Sessions, ttl time.Duration) (*AliveCache, *cacheClock) {
	clock := &cacheClock{t: time.Date(2026, 11, 15, 8, 0, 0, 0, time.UTC)}
	c := NewAliveCache(store, ttl)
	c.now = clock.now
	return c, clock
}

const (
	sidA = "0b8f1c2e-1111-4a1a-8a1a-000000000001"
	sidB = "0b8f1c2e-1111-4a1a-8a1a-000000000002"
	sidC = "0b8f1c2e-1111-4a1a-8a1a-000000000003"
	uidX = "9a9a9a9a-2222-4b2b-8b2b-000000000001"
	uidY = "9a9a9a9a-2222-4b2b-8b2b-000000000002"
)

func mustAlive(t *testing.T, c *AliveCache, sid, want string) {
	t.Helper()
	got, err := c.Alive(context.Background(), sid)
	if err != nil || got != want {
		t.Fatalf("Alive(%s) = %q, %v; want %q", sid, got, err, want)
	}
}

func TestAliveCacheAnswersFromMemoryForTheTTL(t *testing.T) {
	store := &aliveStub{users: map[string]string{sidA: uidX}}
	c, clock := newCacheAt(store, 30*time.Second)
	mustAlive(t, c, sidA, uidX)
	mustAlive(t, c, sidA, uidX)
	clock.advance(29 * time.Second)
	mustAlive(t, c, sidA, uidX)
	if n := store.calls.Load(); n != 1 {
		t.Fatalf("store asked %d times within the TTL, want 1", n)
	}
	clock.advance(time.Second) // 30 s: the entry is stale
	store.end(sidA)
	if _, err := c.Alive(context.Background(), sidA); !errors.Is(err, ErrNoSession) {
		t.Fatalf("after the TTL the store must be asked again: %v", err)
	}
	if n := store.calls.Load(); n != 2 {
		t.Fatalf("store asked %d times, want 2", n)
	}
}

func TestAliveCacheNeverCachesARefusalOrAFailure(t *testing.T) {
	store := &aliveStub{users: map[string]string{}}
	c, _ := newCacheAt(store, time.Hour)
	for i := 0; i < 3; i++ {
		if _, err := c.Alive(context.Background(), sidA); !errors.Is(err, ErrNoSession) {
			t.Fatalf("unknown session: %v", err)
		}
	}
	broken := errors.New("db down")
	store.mu.Lock()
	store.err = broken
	store.mu.Unlock()
	for i := 0; i < 3; i++ {
		if _, err := c.Alive(context.Background(), sidA); !errors.Is(err, broken) {
			t.Fatalf("a store failure must pass through unchanged: %v", err)
		}
	}
	if n := store.calls.Load(); n != 6 {
		t.Fatalf("store asked %d times, want 6 (nothing cached)", n)
	}
	// Once the store works and the session exists, it is answered (the failure left nothing behind).
	store.mu.Lock()
	store.err, store.users[sidA] = nil, uidX
	store.mu.Unlock()
	mustAlive(t, c, sidA, uidX)
}

func TestAliveCacheForgetEndsOneSession(t *testing.T) {
	store := &aliveStub{users: map[string]string{sidA: uidX, sidB: uidX}}
	c, _ := newCacheAt(store, time.Hour)
	mustAlive(t, c, sidA, uidX)
	mustAlive(t, c, sidB, uidX)
	store.end(sidA)
	c.Forget(sidA)
	if _, err := c.Alive(context.Background(), sidA); !errors.Is(err, ErrNoSession) {
		t.Fatalf("a forgotten session must be asked again: %v", err)
	}
	before := store.calls.Load()
	mustAlive(t, c, sidB, uidX) // still cached
	if store.calls.Load() != before {
		t.Error("Forget must leave other sessions cached")
	}
	c.Forget("unknown")
	c.Forget("")
}

func TestAliveCacheForgetUserEndsEverySessionOfThatUser(t *testing.T) {
	store := &aliveStub{users: map[string]string{sidA: uidX, sidB: uidX, sidC: uidY}}
	c, _ := newCacheAt(store, time.Hour)
	for sid, uid := range map[string]string{sidA: uidX, sidB: uidX, sidC: uidY} {
		mustAlive(t, c, sid, uid)
	}
	store.end(sidA)
	store.end(sidB)
	c.ForgetUser(uidX)
	for _, sid := range []string{sidA, sidB} {
		if _, err := c.Alive(context.Background(), sid); !errors.Is(err, ErrNoSession) {
			t.Errorf("%s of the user must be asked again: %v", sid, err)
		}
	}
	before := store.calls.Load()
	mustAlive(t, c, sidC, uidY)
	if store.calls.Load() != before {
		t.Error("ForgetUser must leave other users cached")
	}
}

func TestAliveCacheForgetAllEmptiesIt(t *testing.T) {
	store := &aliveStub{users: map[string]string{sidA: uidX, sidC: uidY}}
	c, _ := newCacheAt(store, time.Hour)
	mustAlive(t, c, sidA, uidX)
	mustAlive(t, c, sidC, uidY)
	c.ForgetAll()
	mustAlive(t, c, sidA, uidX)
	mustAlive(t, c, sidC, uidY)
	if n := store.calls.Load(); n != 4 {
		t.Errorf("store asked %d times, want 4", n)
	}
}

func TestAliveCacheIgnoresLetterCase(t *testing.T) {
	store := &aliveStub{users: map[string]string{sidA: uidX}}
	c, _ := newCacheAt(store, time.Hour)
	mustAlive(t, c, sidA, uidX)
	c.Forget(upper(sidA))
	store.end(sidA)
	if _, err := c.Alive(context.Background(), sidA); !errors.Is(err, ErrNoSession) {
		t.Fatalf("Forget with another letter case must still forget: %v", err)
	}
	store.mu.Lock()
	store.users[sidA] = uidX
	store.mu.Unlock()
	mustAlive(t, c, sidA, uidX)
	c.ForgetUser(upper(uidX))
	store.end(sidA)
	if _, err := c.Alive(context.Background(), sidA); !errors.Is(err, ErrNoSession) {
		t.Fatalf("ForgetUser with another letter case must still forget: %v", err)
	}
}

func upper(s string) string {
	b := []byte(s)
	for i, ch := range b {
		if ch >= 'a' && ch <= 'z' {
			b[i] = ch - 'a' + 'A'
		}
	}
	return string(b)
}

// A revocation that arrives while a lookup is in flight must win: the lookup's (now stale) "alive"
// answer is not stored, so the next request asks the store.
func TestAliveCacheARevocationDuringALookupIsNotUndone(t *testing.T) {
	for name, forget := range map[string]func(*AliveCache){
		"Forget":     func(c *AliveCache) { c.Forget(sidA) },
		"ForgetUser": func(c *AliveCache) { c.ForgetUser(uidX) },
		"ForgetAll":  func(c *AliveCache) { c.ForgetAll() },
	} {
		t.Run(name, func(t *testing.T) {
			store := &aliveStub{users: map[string]string{sidA: uidX}, block: make(chan struct{}), inside: make(chan struct{})}
			c, _ := newCacheAt(store, time.Hour)
			done := make(chan struct{})
			go func() {
				defer close(done)
				_, _ = c.Alive(context.Background(), sidA) // read "alive" before the revocation
			}()
			<-store.inside
			store.end(sidA)
			forget(c)
			close(store.block) // the lookup returns its stale "alive" now
			<-done
			store.mu.Lock()
			store.block, store.inside = nil, nil
			store.mu.Unlock()
			if _, err := c.Alive(context.Background(), sidA); !errors.Is(err, ErrNoSession) {
				t.Fatalf("the in-flight answer was cached over the revocation: %v", err)
			}
		})
	}
}

func TestAliveCacheWithoutATTLAlwaysAsksTheStore(t *testing.T) {
	store := &aliveStub{users: map[string]string{sidA: uidX}}
	c, _ := newCacheAt(store, 0)
	mustAlive(t, c, sidA, uidX)
	mustAlive(t, c, sidA, uidX)
	if n := store.calls.Load(); n != 2 {
		t.Errorf("store asked %d times, want 2", n)
	}
}

func TestAliveCacheStaysBounded(t *testing.T) {
	store := &aliveStub{users: map[string]string{}}
	c, clock := newCacheAt(store, time.Minute)
	c.max = 10
	for i := 0; i < 25; i++ {
		sid := sidFor(i)
		store.mu.Lock()
		store.users[sid] = uidX
		store.mu.Unlock()
		mustAlive(t, c, sid, uidX)
		if i == 12 {
			clock.advance(2 * time.Minute) // the first entries go stale
		}
		if n := c.size(); n > 10 {
			t.Fatalf("the cache holds %d entries, more than its bound of 10", n)
		}
	}
}

func sidFor(i int) string {
	const hex = "0123456789abcdef"
	return "0b8f1c2e-1111-4a1a-8a1a-0000000000" + string(hex[i/16]) + string(hex[i%16])
}
