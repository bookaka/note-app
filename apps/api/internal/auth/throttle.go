package auth

import (
	"crypto/sha256"
	"encoding/hex"
	"net"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	throttleWindow      = 15 * time.Minute
	pairFailureLimit    = 5
	addressFailureLimit = 20
	maxThrottleEntries  = 10_000
)

// Throttle limits sign-in attempts, in memory (one server instance). Failures are counted per
// (identifier, address) pair and per address, so an attacker locks only their own pair and
// cannot lock the owner out. A lock gives the same answer whether or not the identifier exists.
// A restart clears it.
type Throttle struct {
	now func() time.Time
	mu  sync.Mutex
	m   map[string]*throttleEntry
	// lastPrune keeps cleaning off the hot path: a full pass runs at most once a minute, or when
	// the table is full.
	lastPrune time.Time
}

type throttleEntry struct {
	failures    []time.Time
	lockedUntil time.Time
}

// NewThrottle returns a throttle that reads time from now (time.Now in production).
func NewThrottle(now func() time.Time) *Throttle {
	return &Throttle{now: now, m: map[string]*throttleEntry{}}
}

func normalize(identifier string) string { return strings.ToLower(strings.TrimSpace(identifier)) }

// pairKey bounds the key size: a long identifier is replaced by its SHA-256, so the table never
// stores attacker-sized strings.
func pairKey(identifier, address string) string {
	id := normalize(identifier)
	if len(id) > 128 {
		sum := sha256.Sum256([]byte(id))
		id = "h:" + hex.EncodeToString(sum[:])
	}
	return "p|" + id + "|" + normalizeAddress(address)
}

// normalizeAddress groups IPv6 addresses by their /64 (one host can otherwise rotate through
// 2^64 source addresses) and keeps unparseable values bounded.
func normalizeAddress(address string) string {
	ip := net.ParseIP(address)
	switch {
	case ip == nil:
		if len(address) > 64 {
			return address[:64]
		}
		return address
	case ip.To4() != nil:
		return ip.To4().String()
	default:
		return ip.Mask(net.CIDRMask(64, 128)).String() + "/64"
	}
}
func addressKey(address string) string { return "a|" + normalizeAddress(address) }

// Check returns how long the caller must wait, or zero.
func (t *Throttle) Check(identifier, address string) time.Duration {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	var wait time.Duration
	for _, key := range []string{pairKey(identifier, address), addressKey(address)} {
		if e, ok := t.m[key]; ok && e.lockedUntil.After(now) {
			if d := e.lockedUntil.Sub(now); d > wait {
				wait = d
			}
		}
	}
	return wait
}

// Fail records a failed attempt.
func (t *Throttle) Fail(identifier, address string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	if now.Sub(t.lastPrune) >= time.Minute || len(t.m) >= maxThrottleEntries {
		t.prune(now)
		t.lastPrune = now
	}
	t.record(pairKey(identifier, address), pairFailureLimit, now)
	t.record(addressKey(address), addressFailureLimit, now)
}

// Reserve is the check and the count in ONE step. It returns how long the caller must wait, or,
// when the attempt is allowed, zero after counting it as a failure. Because the count happens
// before the slow password check, a burst of parallel guesses cannot all slip through: only the
// first few reservations succeed. Give the reservation back with Release or Success.
func (t *Throttle) Reserve(identifier, address string) time.Duration {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	var wait time.Duration
	for _, key := range []string{pairKey(identifier, address), addressKey(address)} {
		if e, ok := t.m[key]; ok && e.lockedUntil.After(now) {
			if d := e.lockedUntil.Sub(now); d > wait {
				wait = d
			}
		}
	}
	if wait > 0 {
		return wait
	}
	if now.Sub(t.lastPrune) >= time.Minute || len(t.m) >= maxThrottleEntries {
		t.prune(now)
		t.lastPrune = now
	}
	t.record(pairKey(identifier, address), pairFailureLimit, now)
	t.record(addressKey(address), addressFailureLimit, now)
	return 0
}

// Release gives back the reservation of an attempt that was not a password guess (for example a
// malformed request).
func (t *Throttle) Release(identifier, address string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.refund(pairKey(identifier, address), pairFailureLimit)
	t.refund(addressKey(address), addressFailureLimit)
}

// Clear forgets the failures of a pair and nothing else (the password was reset by email).
func (t *Throttle) Clear(identifier, address string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.m, pairKey(identifier, address))
}

// Success clears the pair (a correct password) and gives back the address reservation.
func (t *Throttle) Success(identifier, address string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.m, pairKey(identifier, address))
	t.refund(addressKey(address), addressFailureLimit)
}

// refund removes the newest failure of key and lifts a lock that this failure alone had caused.
func (t *Throttle) refund(key string, limit int) {
	e := t.m[key]
	if e == nil || len(e.failures) == 0 {
		return
	}
	e.failures = e.failures[:len(e.failures)-1]
	if len(e.failures) < limit {
		e.lockedUntil = time.Time{}
	}
}

func (t *Throttle) record(key string, limit int, now time.Time) {
	e := t.m[key]
	if e == nil {
		e = &throttleEntry{}
		t.m[key] = e
	}
	cutoff := now.Add(-throttleWindow)
	kept := e.failures[:0]
	for _, f := range e.failures {
		if f.After(cutoff) {
			kept = append(kept, f)
		}
	}
	e.failures = append(kept, now)
	if len(e.failures) >= limit && !e.lockedUntil.After(now) {
		e.lockedUntil = now.Add(throttleWindow)
	}
}

// prune drops expired entries; if the table is still too big, it drops the oldest ones.
func (t *Throttle) prune(now time.Time) {
	cutoff := now.Add(-throttleWindow)
	for key, e := range t.m {
		last := e.lockedUntil
		if n := len(e.failures); n > 0 && e.failures[n-1].After(last) {
			last = e.failures[n-1]
		}
		if !e.lockedUntil.After(now) && !last.After(cutoff) {
			delete(t.m, key)
		}
	}
	if len(t.m) < maxThrottleEntries {
		return
	}
	// Still full of live entries: drop the oldest tenth of the UNLOCKED ones in one pass, so the
	// next many inserts are cheap and a flood cannot free a locked pair.
	type aged struct {
		key   string
		stamp time.Time
	}
	var unlocked []aged
	for key, e := range t.m {
		if e.lockedUntil.After(now) {
			continue
		}
		stamp := now
		if len(e.failures) > 0 {
			stamp = e.failures[len(e.failures)-1]
		}
		unlocked = append(unlocked, aged{key, stamp})
	}
	sort.Slice(unlocked, func(i, j int) bool { return unlocked[i].stamp.Before(unlocked[j].stamp) })
	drop := len(t.m) / 10
	if drop > len(unlocked) {
		drop = len(unlocked)
	}
	for _, a := range unlocked[:drop] {
		delete(t.m, a.key)
	}
}

func (t *Throttle) size() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.m)
}
