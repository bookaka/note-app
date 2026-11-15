package auth

import (
	"context"
	"strings"
	"sync"
	"time"
)

// AliveCacheTTL is how long the server trusts a "session alive" answer without asking the
// database again. Revocations do not wait for it: the revoke listener forgets them at once.
const AliveCacheTTL = 30 * time.Second

const maxAliveEntries = 100_000

// AliveCache answers Sessions.Alive from memory for a short time, so a signed-in request costs no
// database query most of the time. Only "alive" answers are kept: a refused session and a failure
// are asked again every time. Forget, ForgetUser and ForgetAll drop entries when a revocation is
// announced (the live gateway's listener on RevokeChannel calls them, also for revocations made by
// another process), so a revoked session is refused on its next request rather than after the TTL.
type AliveCache struct {
	sessions Sessions
	ttl      time.Duration
	now      func() time.Time
	max      int

	mu sync.Mutex
	// gen counts revocations. A lookup that started before one may have read a session that is
	// now ended; its answer is used for that one request but not stored.
	gen     uint64
	entries map[string]aliveEntry // session id (lower case) -> entry
}

type aliveEntry struct {
	userID string
	until  time.Time
}

// NewAliveCache puts a cache of ttl in front of sessions.Alive. A ttl of zero or less caches
// nothing (every call asks the store).
func NewAliveCache(sessions Sessions, ttl time.Duration) *AliveCache {
	return &AliveCache{sessions: sessions, ttl: ttl, now: time.Now, max: maxAliveEntries, entries: map[string]aliveEntry{}}
}

// Alive returns the user of a live session, like Sessions.Alive. Errors come from the store
// unchanged (apperr.ErrNoSession for a session that is not alive).
func (c *AliveCache) Alive(ctx context.Context, sessionID string) (string, error) {
	key := strings.ToLower(sessionID)
	c.mu.Lock()
	if e, ok := c.entries[key]; ok {
		if c.now().Before(e.until) {
			c.mu.Unlock()
			return e.userID, nil
		}
		delete(c.entries, key)
	}
	gen := c.gen
	c.mu.Unlock()

	userID, err := c.sessions.Alive(ctx, sessionID)
	if err != nil || c.ttl <= 0 {
		return userID, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.gen != gen {
		return userID, nil // a revocation arrived meanwhile: do not keep a possibly stale answer
	}
	now := c.now()
	if len(c.entries) >= c.max {
		for k, e := range c.entries {
			if !now.Before(e.until) {
				delete(c.entries, k)
			}
		}
		if len(c.entries) >= c.max {
			c.entries = map[string]aliveEntry{} // still full: start over (only costs lookups)
		}
	}
	c.entries[key] = aliveEntry{userID: userID, until: now.Add(c.ttl)}
	return userID, nil
}

// Forget drops one session (it was revoked).
func (c *AliveCache) Forget(sessionID string) {
	key := strings.ToLower(sessionID)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.gen++
	delete(c.entries, key)
}

// ForgetUser drops every session of a user (all of them were revoked, or the user was disabled).
func (c *AliveCache) ForgetUser(userID string) {
	userID = strings.ToLower(userID)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.gen++
	for k, e := range c.entries {
		if strings.ToLower(e.userID) == userID {
			delete(c.entries, k)
		}
	}
}

// ForgetAll empties the cache. The listener calls it after it reconnected, when an announcement
// may have been missed.
func (c *AliveCache) ForgetAll() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.gen++
	c.entries = map[string]aliveEntry{}
}

// size is the number of entries (tests).
func (c *AliveCache) size() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.entries)
}
