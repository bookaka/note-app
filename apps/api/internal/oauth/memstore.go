package oauth

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"sync"
	"time"
)

// MemStore is a Store in memory, for tests of this package and of the MCP endpoint.
type MemStore struct {
	mu       sync.Mutex
	clients  map[string]Client
	requests map[[32]byte]Request
	codes    map[[32]byte]Code
	grants   map[string]*memGrant
}

type memGrant struct {
	Grant
	refresh   [32]byte
	prev      *[32]byte
	rotatedAt time.Time
	revoked   bool
}

// NewMemStore returns an empty store.
func NewMemStore() *MemStore {
	return &MemStore{clients: map[string]Client{}, requests: map[[32]byte]Request{}, codes: map[[32]byte]Code{}, grants: map[string]*memGrant{}}
}

func (m *MemStore) CreateClient(_ context.Context, c Client) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.clients[c.ID] = c
	return nil
}

func (m *MemStore) Client(_ context.Context, id string) (Client, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, ok := m.clients[id]
	if !ok {
		return Client{}, ErrNotFound
	}
	return c, nil
}

func (m *MemStore) SaveRequest(_ context.Context, h [32]byte, r Request) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.requests[h] = r
	return nil
}

func (m *MemStore) Request(_ context.Context, h [32]byte, now time.Time) (Request, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.requests[h]
	if !ok || !now.Before(r.ExpiresAt) {
		return Request{}, ErrNotFound
	}
	return r, nil
}

func (m *MemStore) SetRequestUser(_ context.Context, h [32]byte, userID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.requests[h]
	if !ok {
		return ErrNotFound
	}
	r.UserID = userID
	m.requests[h] = r
	return nil
}

func (m *MemStore) DeleteRequest(_ context.Context, h [32]byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.requests, h)
	return nil
}

func (m *MemStore) SaveCode(_ context.Context, h [32]byte, c Code) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.codes[h] = c
	return nil
}

func (m *MemStore) TakeCode(_ context.Context, h [32]byte, now time.Time) (Code, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, ok := m.codes[h]
	delete(m.codes, h)
	if !ok || !now.Before(c.ExpiresAt) {
		return Code{}, ErrNotFound
	}
	return c, nil
}

func (m *MemStore) CreateGrant(_ context.Context, g Grant, refresh [32]byte) (Grant, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	g.ID = hex.EncodeToString(b)
	if c, ok := m.clients[g.ClientID]; ok {
		g.ClientName = c.Name
	}
	m.grants[g.ID] = &memGrant{Grant: g, refresh: refresh}
	return g, nil
}

func (m *MemStore) Rotate(_ context.Context, presented, next [32]byte, now time.Time) (Grant, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.grants {
		if g.revoked || !now.Before(g.RefreshExpiresAt) {
			continue
		}
		switch {
		case g.refresh == presented:
			p := g.refresh
			g.prev, g.refresh, g.rotatedAt = &p, next, now
			g.RefreshExpiresAt = now.Add(RefreshLifetime)
			return g.Grant, nil
		case g.prev != nil && *g.prev == presented:
			if now.Sub(g.rotatedAt) > RefreshReuseWait {
				g.revoked = true
				return Grant{}, ErrReuse
			}
			g.refresh, g.rotatedAt = next, now
			return g.Grant, nil
		}
	}
	return Grant{}, ErrNotFound
}

func (m *MemStore) Grant(_ context.Context, id string, now time.Time) (Grant, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	g, ok := m.grants[id]
	if !ok || g.revoked || !now.Before(g.RefreshExpiresAt) {
		return Grant{}, ErrNotFound
	}
	return g.Grant, nil
}

func (m *MemStore) Touch(_ context.Context, id string, now time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if g, ok := m.grants[id]; ok {
		g.LastUsedAt = &now
	}
	return nil
}

func (m *MemStore) List(_ context.Context, userID string, now time.Time) ([]Grant, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []Grant
	for _, g := range m.grants {
		if g.UserID == userID && !g.revoked && now.Before(g.RefreshExpiresAt) {
			out = append(out, g.Grant)
		}
	}
	return out, nil
}

func (m *MemStore) Revoke(_ context.Context, userID, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	g, ok := m.grants[id]
	if !ok || g.UserID != userID || g.revoked {
		return ErrNotFound
	}
	g.revoked = true
	return nil
}

func (m *MemStore) RevokeByRefresh(_ context.Context, h [32]byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.grants {
		if g.refresh == h || (g.prev != nil && *g.prev == h) {
			g.revoked = true
		}
	}
	return nil
}

func (m *MemStore) DeleteExpired(_ context.Context, now time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for h, r := range m.requests {
		if !now.Before(r.ExpiresAt) {
			delete(m.requests, h)
		}
	}
	for h, c := range m.codes {
		if !now.Before(c.ExpiresAt) {
			delete(m.codes, h)
		}
	}
	return nil
}
