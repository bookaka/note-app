package auth

import (
	"sync"
	"time"
)

// Limiter is a small fixed-window rate limiter per key (one server instance, in memory). It limits
// the unauthenticated Google endpoints, which create database rows and call the provider.
type Limiter struct {
	now    func() time.Time
	max    int
	window time.Duration
	mu     sync.Mutex
	m      map[string]*limitEntry
}

type limitEntry struct {
	start time.Time
	count int
}

const maxLimiterEntries = 10_000

// NewLimiter allows max calls per key in each window.
func NewLimiter(now func() time.Time, max int, window time.Duration) *Limiter {
	return &Limiter{now: now, max: max, window: window, m: map[string]*limitEntry{}}
}

// Allow counts a call and returns zero when it is allowed, or how long to wait.
func (l *Limiter) Allow(key string) time.Duration {
	if len(key) > 128 {
		key = key[:128]
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	e := l.m[key]
	if e == nil || now.Sub(e.start) >= l.window {
		if len(l.m) >= maxLimiterEntries {
			for k, v := range l.m { // drop expired windows; if still full, drop arbitrary ones
				if now.Sub(v.start) >= l.window || len(l.m) >= maxLimiterEntries {
					delete(l.m, k)
				}
				if len(l.m) < maxLimiterEntries*9/10 {
					break
				}
			}
		}
		e = &limitEntry{start: now}
		l.m[key] = e
	}
	if e.count >= l.max {
		return e.start.Add(l.window).Sub(now)
	}
	e.count++
	return 0
}
