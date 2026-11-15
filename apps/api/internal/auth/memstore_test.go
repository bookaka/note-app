package auth

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/hkdf"
)

// In-memory implementations of the storage interfaces, for the spike tests, plus the session
// cases that both the in-memory and the PostgreSQL session stores must pass (the PostgreSQL run
// is in pgstore_integration_test.go).

type memDirectory struct {
	mu         sync.Mutex
	users      map[string]*User // by id
	identities map[string]string
	writes     int // counts every change, so tests can assert "nothing was created"
}

func newMemDirectory() *memDirectory {
	return &memDirectory{users: map[string]*User{}, identities: map[string]string{}}
}

func (d *memDirectory) add(u User) *User {
	d.mu.Lock()
	defer d.mu.Unlock()
	c := u
	d.users[u.ID] = &c
	return &c
}

func (d *memDirectory) FindByEmail(ctx context.Context, email string) (*User, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, u := range d.users {
		if strings.EqualFold(u.Email, email) {
			c := *u
			return &c, nil
		}
	}
	return nil, ErrUserNotFound
}

func (d *memDirectory) FindByID(_ context.Context, id string) (*User, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if u, ok := d.users[id]; ok {
		c := *u
		return &c, nil
	}
	return nil, ErrUserNotFound
}

func (d *memDirectory) FindByIdentity(_ context.Context, provider, subject string) (*User, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if id, ok := d.identities[provider+"|"+subject]; ok {
		c := *d.users[id]
		return &c, nil
	}
	return nil, ErrUserNotFound
}

func (d *memDirectory) HasIdentity(_ context.Context, userID, provider string) (bool, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for key, id := range d.identities {
		if id == userID && strings.HasPrefix(key, provider+"|") {
			return true, nil
		}
	}
	return false, nil
}

func (d *memDirectory) LinkIdentity(_ context.Context, userID, provider, subject, email string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if _, taken := d.identities[provider+"|"+subject]; taken {
		return ErrIdentityTaken
	}
	for key, id := range d.identities {
		if id == userID && strings.HasPrefix(key, provider+"|") {
			return ErrAlreadyLinked
		}
	}
	d.identities[provider+"|"+subject] = userID
	d.writes++
	return nil
}

func (d *memDirectory) UnlinkIdentity(_ context.Context, userID, provider string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.users[userID].PasswordHash == "" {
		return ErrLastMethod
	}
	for key, id := range d.identities {
		if id == userID && strings.HasPrefix(key, provider+"|") {
			delete(d.identities, key)
			d.writes++
		}
	}
	return nil
}

// memSession is one session row of the in-memory store. Like the database it keeps hashes only.
type memSession struct {
	id, userID     string
	refreshHash    []byte
	prevHash       []byte
	rotation       int
	salt           []byte
	rotatedAt      time.Time // zero until the first rotation
	refreshExpires time.Time
	hardExpires    time.Time
	revoked        bool
}

// memSessions is the in-memory Sessions with the same rules as PGSessions: rotation, the 30 s
// grace, reuse ending the session, the 90-day sliding and 365-day caps. Revocations are announced
// on a channel with the same payload as the PostgreSQL notification.
type memSessions struct {
	mu         sync.Mutex
	tokens     *Tokens
	refreshKey []byte
	now        func() time.Time
	sessions   map[string]*memSession
	retired    map[string]string // hash of every retired refresh token -> session id
	disabled   map[string]bool
	hashes     map[string]string // current password hash by user, only where a test set one
	announced  chan string
	n          int // sessions created
}

func newMemSessions() *memSessions {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		panic(err)
	}
	return newMemSessionsAt(key, time.Now)
}

func newMemSessionsAt(key []byte, now func() time.Time) *memSessions {
	tokens, err := NewTokens(key, now)
	if err != nil {
		panic(err)
	}
	refreshKey, err := newRefreshKey(key)
	if err != nil {
		panic(err)
	}
	return &memSessions{
		tokens: tokens, refreshKey: refreshKey, now: now,
		sessions: map[string]*memSession{}, retired: map[string]string{}, disabled: map[string]bool{},
		announced: make(chan string, 64),
	}
}

func (s *memSessions) clock() time.Time { return s.now().UTC().Truncate(time.Microsecond) }

func (s *memSessions) disable(userID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.disabled[userID] = true
}

func (s *memSessions) announce(userID, sessionID string) {
	select {
	case s.announced <- revokePayload(userID, sessionID):
	default:
	}
}

func (s *memSessions) Create(ctx context.Context, userID, label string) (Pair, error) {
	return s.create(ctx, userID, label, nil)
}

// CreateForPassword refuses a stale hash when the test told the store the current one (setHash);
// a user the store knows no hash of is accepted.
func (s *memSessions) CreateForPassword(ctx context.Context, userID, label, verifiedHash string) (Pair, error) {
	return s.create(ctx, userID, label, &verifiedHash)
}

func (s *memSessions) setHash(userID, hash string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.hashes == nil {
		s.hashes = map[string]string{}
	}
	s.hashes[userID] = hash
}

func (s *memSessions) create(_ context.Context, userID, _ string, verifiedHash *string) (Pair, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if userID == "" || s.disabled[userID] {
		if verifiedHash != nil {
			return Pair{}, ErrPasswordChanged
		}
		return Pair{}, ErrUserNotFound
	}
	if cur, known := s.hashes[userID]; verifiedHash != nil && known && cur != *verifiedHash {
		return Pair{}, ErrPasswordChanged
	}
	id, err := newSessionID()
	if err != nil {
		return Pair{}, err
	}
	salt := make([]byte, refreshSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return Pair{}, err
	}
	now := s.clock()
	access, accessExpires, err := s.tokens.Issue(userID, id)
	if err != nil {
		return Pair{}, err
	}
	refresh := deriveRefresh(s.refreshKey, id, salt, 0)
	rec := &memSession{
		id: id, userID: userID, refreshHash: tokenHash(refresh), salt: salt,
		refreshExpires: now.Add(RefreshLifetime), hardExpires: now.Add(SessionCap),
	}
	s.sessions[id] = rec
	s.n++
	return Pair{AccessToken: access, AccessExpires: accessExpires, RefreshToken: refresh,
		RefreshExpires: rec.refreshExpires, SessionID: id}, nil
}

func (s *memSessions) Refresh(_ context.Context, token string) (Pair, error) {
	if !refreshShapeOK(token) {
		return Pair{}, ErrNoSession
	}
	h := tokenHash(token)
	s.mu.Lock()
	defer s.mu.Unlock()
	var rec *memSession
	current := false
	for _, r := range s.sessions {
		if bytes.Equal(r.refreshHash, h) {
			rec, current = r, true
			break
		}
	}
	if rec == nil {
		rec = s.sessions[s.retired[string(h)]]
	}
	if rec == nil || rec.revoked || s.disabled[rec.userID] {
		return Pair{}, ErrNoSession
	}
	now := s.clock()
	if !now.Before(rec.hardExpires) || !now.Before(rec.refreshExpires) {
		return Pair{}, ErrNoSession
	}
	if !current {
		if !bytes.Equal(rec.prevHash, h) || !withinGrace(now, rec.rotatedAt) {
			rec.revoked = true
			s.announce(rec.userID, rec.id)
			return Pair{}, ErrNoSession
		}
		access, accessExpires, err := s.tokens.Issue(rec.userID, rec.id)
		if err != nil {
			return Pair{}, err
		}
		return Pair{AccessToken: access, AccessExpires: accessExpires,
			RefreshToken:   deriveRefresh(s.refreshKey, rec.id, rec.salt, rec.rotation),
			RefreshExpires: rec.refreshExpires, SessionID: rec.id}, nil
	}
	next := rec.rotation + 1
	refresh := deriveRefresh(s.refreshKey, rec.id, rec.salt, next)
	access, accessExpires, err := s.tokens.Issue(rec.userID, rec.id)
	if err != nil {
		return Pair{}, err
	}
	s.retired[string(rec.refreshHash)] = rec.id
	rec.prevHash, rec.refreshHash = rec.refreshHash, tokenHash(refresh)
	rec.rotation, rec.rotatedAt = next, now
	rec.refreshExpires = slidingExpiry(now, rec.hardExpires)
	return Pair{AccessToken: access, AccessExpires: accessExpires, RefreshToken: refresh,
		RefreshExpires: rec.refreshExpires, SessionID: rec.id}, nil
}

func (s *memSessions) Alive(_ context.Context, sessionID string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.sessions[sessionID]
	now := s.clock()
	if !ok || rec.revoked || s.disabled[rec.userID] || !now.Before(rec.refreshExpires) || !now.Before(rec.hardExpires) {
		return "", ErrNoSession
	}
	return rec.userID, nil
}

func (s *memSessions) Revoke(_ context.Context, sessionID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if rec, ok := s.sessions[sessionID]; ok && !rec.revoked {
		rec.revoked = true
		s.announce(rec.userID, rec.id)
	}
	return nil
}

func (s *memSessions) RevokeAll(_ context.Context, userID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, rec := range s.sessions {
		if rec.userID == userID {
			rec.revoked = true
		}
	}
	s.announce(userID, "")
	return nil
}

// RevokeOthersTx ignores tx: the in-memory store has no transactions.
func (s *memSessions) RevokeOthersTx(_ context.Context, _ pgx.Tx, userID, keepSessionID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, rec := range s.sessions {
		if rec.userID == userID && rec.id != keepSessionID && !rec.revoked {
			rec.revoked = true
			s.announce(rec.userID, rec.id)
		}
	}
	return nil
}

// ReissueTx ignores tx: the in-memory store has no transactions.
func (s *memSessions) ReissueTx(_ context.Context, _ pgx.Tx, sessionID string) (Pair, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec := s.sessions[sessionID]
	if rec == nil || rec.revoked || s.disabled[rec.userID] {
		return Pair{}, ErrNoSession
	}
	now := s.clock()
	if !now.Before(rec.hardExpires) || !now.Before(rec.refreshExpires) {
		return Pair{}, ErrNoSession
	}
	next := rec.rotation + 1
	refresh := deriveRefresh(s.refreshKey, rec.id, rec.salt, next)
	access, accessExpires, err := s.tokens.Issue(rec.userID, rec.id)
	if err != nil {
		return Pair{}, err
	}
	s.retired[string(rec.refreshHash)] = rec.id
	rec.prevHash, rec.refreshHash = rec.refreshHash, tokenHash(refresh)
	rec.rotation, rec.rotatedAt = next, now
	rec.refreshExpires = slidingExpiry(now, rec.hardExpires)
	return Pair{AccessToken: access, AccessExpires: accessExpires, RefreshToken: refresh,
		RefreshExpires: rec.refreshExpires, SessionID: rec.id}, nil
}

type memFlows struct {
	mu    sync.Mutex
	flows map[string]FlowRecord
	codes map[string]CodeRecord
}

func newMemFlows() *memFlows {
	return &memFlows{flows: map[string]FlowRecord{}, codes: map[string]CodeRecord{}}
}

func (m *memFlows) SaveFlow(_ context.Context, f FlowRecord) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.flows[string(f.StateHash)] = f
	return nil
}

func (m *memFlows) TakeFlow(_ context.Context, stateHash []byte) (FlowRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	f, ok := m.flows[string(stateHash)]
	if !ok {
		return FlowRecord{}, ErrBadState
	}
	delete(m.flows, string(stateHash))
	return f, nil
}

func (m *memFlows) SaveCode(_ context.Context, c CodeRecord) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.codes[string(c.CodeHash)] = c
	return nil
}

func (m *memFlows) DeleteExpired(_ context.Context, now time.Time) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for k, f := range m.flows {
		if now.After(f.ExpiresAt) {
			delete(m.flows, k)
			n++
		}
	}
	for k, c := range m.codes {
		if now.After(c.ExpiresAt) {
			delete(m.codes, k)
			n++
		}
	}
	return n, nil
}

func (m *memFlows) TakeCode(_ context.Context, codeHash []byte) (CodeRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, ok := m.codes[string(codeHash)]
	if !ok {
		return CodeRecord{}, ErrBadCode
	}
	delete(m.codes, string(codeHash))
	return c, nil
}

func isErr(err, target error) bool { return errors.Is(err, target) }

// ---- session cases shared by the in-memory and the PostgreSQL store ----

// testClock is an injected clock that only moves when a test moves it.
type testClock struct {
	mu sync.Mutex
	t  time.Time
}

func newTestClock() *testClock {
	return &testClock{t: time.Date(2026, 11, 15, 8, 30, 0, 0, time.UTC)}
}

func (c *testClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *testClock) advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

const day = 24 * time.Hour

// sessionHarness is one session store under test, driven by an injected clock.
type sessionHarness struct {
	store  Sessions
	clock  *testClock
	key    []byte  // the JWT signing key the store was built with
	tokens *Tokens // verifies access tokens with the same key and clock
	// newUser makes an enabled account and returns its id.
	newUser func(t *testing.T) string
	disable func(t *testing.T, userID string)
	// listen starts listening for revocation announcements; the returned function waits briefly
	// for the next payload.
	listen func(t *testing.T) func() (string, bool)
	// revokeOthers runs RevokeOthersTx in a committed transaction.
	revokeOthers func(t *testing.T, userID, keepSessionID string) error
	// reissue runs ReissueTx in a committed transaction.
	reissue func(t *testing.T, sessionID string) (Pair, error)
	// salt returns the stored refresh salt of a session.
	salt func(t *testing.T, sessionID string) []byte
	// dump returns everything stored for a session as text.
	dump func(t *testing.T, sessionID string) string
}

func newMemHarness(t *testing.T) sessionHarness {
	t.Helper()
	clock := newTestClock()
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	store := newMemSessionsAt(key, clock.now)
	users := 0
	return sessionHarness{
		store: store, clock: clock, key: key, tokens: store.tokens,
		newUser: func(*testing.T) string {
			users++
			return fmt.Sprintf("00000000-0000-4000-8000-%012d", users)
		},
		disable: func(_ *testing.T, userID string) { store.disable(userID) },
		listen: func(*testing.T) func() (string, bool) {
			return func() (string, bool) {
				select {
				case p := <-store.announced:
					return p, true
				case <-time.After(100 * time.Millisecond):
					return "", false
				}
			}
		},
		revokeOthers: func(_ *testing.T, userID, keep string) error {
			return store.RevokeOthersTx(context.Background(), nil, userID, keep)
		},
		reissue: func(_ *testing.T, sessionID string) (Pair, error) {
			return store.ReissueTx(context.Background(), nil, sessionID)
		},
		salt: func(t *testing.T, sessionID string) []byte {
			store.mu.Lock()
			defer store.mu.Unlock()
			rec, ok := store.sessions[sessionID]
			if !ok {
				t.Fatalf("no session %s", sessionID)
			}
			return rec.salt
		},
		dump: func(t *testing.T, sessionID string) string {
			store.mu.Lock()
			defer store.mu.Unlock()
			rec, ok := store.sessions[sessionID]
			if !ok {
				t.Fatalf("no session %s", sessionID)
			}
			return fmt.Sprintf("%+v %x %x %x", *rec, rec.refreshHash, rec.prevHash, rec.salt)
		},
	}
}

func mustCreate(t *testing.T, h sessionHarness, userID string) Pair {
	t.Helper()
	p, err := h.store.Create(context.Background(), userID, "android")
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	return p
}

func mustRefresh(t *testing.T, h sessionHarness, token string) Pair {
	t.Helper()
	p, err := h.store.Refresh(context.Background(), token)
	if err != nil {
		t.Fatalf("Refresh at %v: %v", h.clock.now(), err)
	}
	return p
}

func refuseRefresh(t *testing.T, h sessionHarness, token, why string) {
	t.Helper()
	if p, err := h.store.Refresh(context.Background(), token); !errors.Is(err, ErrNoSession) {
		t.Fatalf("%s: Refresh = %+v, %v; want ErrNoSession", why, p, err)
	}
}

func checkAlive(t *testing.T, h sessionHarness, sessionID, userID string) {
	t.Helper()
	got, err := h.store.Alive(context.Background(), sessionID)
	if err != nil || got != userID {
		t.Fatalf("Alive(%s) = %q, %v; want %q", sessionID, got, err, userID)
	}
}

func checkDead(t *testing.T, h sessionHarness, sessionID, why string) {
	t.Helper()
	if got, err := h.store.Alive(context.Background(), sessionID); !errors.Is(err, ErrNoSession) {
		t.Fatalf("%s: Alive(%s) = %q, %v; want ErrNoSession", why, sessionID, got, err)
	}
}

// checkAccess verifies the access token of a pair: it names the user and the session.
func checkAccess(t *testing.T, h sessionHarness, p Pair, userID string) {
	t.Helper()
	c, err := h.tokens.Verify(p.AccessToken)
	if err != nil {
		t.Fatalf("the access token does not verify: %v", err)
	}
	if c.UserID != userID || c.SessionID != p.SessionID {
		t.Fatalf("access claims = %+v, want user %s session %s", c, userID, p.SessionID)
	}
	want := h.clock.now().UTC().Truncate(time.Second).Add(AccessLifetime)
	if !p.AccessExpires.Equal(want) || p.AccessExpires.Location() != time.UTC {
		t.Fatalf("AccessExpires = %v, want %v (UTC)", p.AccessExpires, want)
	}
}

func checkRefreshExpires(t *testing.T, p Pair, want time.Time) {
	t.Helper()
	if !p.RefreshExpires.Equal(want) || p.RefreshExpires.Location() != time.UTC {
		t.Fatalf("RefreshExpires = %v, want %v (UTC)", p.RefreshExpires, want)
	}
}

// expectedRefresh computes the refresh token of rotation n independently of the store:
// "nr_" + base64url(HMAC-SHA256(HKDF-SHA256(key, info "note-api refresh v1"), sid || salt || n)).
func expectedRefresh(t *testing.T, key []byte, sessionID string, salt []byte, n uint64) string {
	t.Helper()
	sub := make([]byte, 32)
	if _, err := io.ReadFull(hkdf.New(sha256.New, key, nil, []byte("note-api refresh v1")), sub); err != nil {
		t.Fatal(err)
	}
	m := hmac.New(sha256.New, sub)
	m.Write([]byte(sessionID))
	m.Write(salt)
	var nb [8]byte
	binary.BigEndian.PutUint64(nb[:], n)
	m.Write(nb[:])
	return "nr_" + base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

func caseCreateGivesPair(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	p := mustCreate(t, h, uid)
	if !strings.HasPrefix(p.RefreshToken, "nr_") || len(p.RefreshToken) != 3+43 {
		t.Fatalf("refresh token = %q, want nr_ + 43 base64url characters", p.RefreshToken)
	}
	checkRefreshExpires(t, p, h.clock.now().Add(90*day))
	checkAccess(t, h, p, uid)
	checkAlive(t, h, p.SessionID, uid)

	salt := h.salt(t, p.SessionID)
	if len(salt) != 16 {
		t.Fatalf("refresh salt has %d bytes, want 16", len(salt))
	}
	if want := expectedRefresh(t, h.key, p.SessionID, salt, 0); p.RefreshToken != want {
		t.Fatal("the refresh token is not HMAC(HKDF(key), sid || salt || 0)")
	}
	// The sub-key is not the JWT key itself.
	m := hmac.New(sha256.New, h.key)
	m.Write([]byte(p.SessionID))
	m.Write(salt)
	m.Write(make([]byte, 8))
	if p.RefreshToken == "nr_"+base64.RawURLEncoding.EncodeToString(m.Sum(nil)) {
		t.Fatal("the refresh token must not be keyed with the JWT signing key itself")
	}

	dump := h.dump(t, p.SessionID)
	for _, secret := range []string{p.RefreshToken, strings.TrimPrefix(p.RefreshToken, "nr_"), p.AccessToken} {
		if strings.Contains(dump, secret) {
			t.Fatal("a token is stored in clear")
		}
	}
	// A second session of the same user is independent.
	q := mustCreate(t, h, uid)
	if q.SessionID == p.SessionID || q.RefreshToken == p.RefreshToken {
		t.Fatal("two sessions share an id or a refresh token")
	}
}

func caseRefreshRotates(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	p0 := mustCreate(t, h, uid)
	h.clock.advance(time.Hour)
	p1 := mustRefresh(t, h, p0.RefreshToken)
	if p1.RefreshToken == p0.RefreshToken || p1.SessionID != p0.SessionID {
		t.Fatalf("refresh must rotate the token within the session: %+v -> %+v", p0, p1)
	}
	checkRefreshExpires(t, p1, h.clock.now().Add(90*day))
	checkAccess(t, h, p1, uid)
	if want := expectedRefresh(t, h.key, p1.SessionID, h.salt(t, p1.SessionID), 1); p1.RefreshToken != want {
		t.Fatal("rotation 1 must be HMAC(HKDF(key), sid || salt || 1)")
	}

	h.clock.advance(time.Minute)
	p2 := mustRefresh(t, h, p1.RefreshToken)
	checkRefreshExpires(t, p2, h.clock.now().Add(90*day)) // slides again
	checkAccess(t, h, p2, uid)

	// The newest token keeps working and rotating.
	h.clock.advance(time.Minute)
	p3 := mustRefresh(t, h, p2.RefreshToken)
	if p3.RefreshToken == p2.RefreshToken || p3.RefreshToken == p1.RefreshToken || p3.RefreshToken == p0.RefreshToken {
		t.Fatal("every rotation must give a new token")
	}
	checkAlive(t, h, p3.SessionID, uid)
}

// rotateTwice makes a session and rotates it twice, a minute apart: p0 and p1 are retired, p2 is
// current, and the clock stands at the second rotation.
func rotateTwice(t *testing.T, h sessionHarness, uid string) (p0, p1, p2 Pair) {
	t.Helper()
	p0 = mustCreate(t, h, uid)
	h.clock.advance(time.Minute)
	p1 = mustRefresh(t, h, p0.RefreshToken)
	h.clock.advance(time.Minute)
	p2 = mustRefresh(t, h, p1.RefreshToken)
	return p0, p1, p2
}

// A token two rotations old, used after the grace, ends the session: a thief who refreshed twice
// with a stolen token loses the session when the real owner comes back with the old one.
func caseRefreshOldTokenEndsSession(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	p0, p1, p2 := rotateTwice(t, h, uid)
	next := h.listen(t)
	h.clock.advance(31 * time.Second)
	refuseRefresh(t, h, p0.RefreshToken, "a token two rotations old")
	checkDead(t, h, p2.SessionID, "reuse of a token two rotations old ends the session")
	refuseRefresh(t, h, p2.RefreshToken, "the newest token of a session ended by reuse")
	refuseRefresh(t, h, p1.RefreshToken, "the previous token of a session ended by reuse")
	payload, ok := next()
	if !ok {
		t.Fatal("ending a session on reuse must be announced")
	}
	checkPayload(t, payload, uid, p2.SessionID, p0, p1, p2)
}

// Only the immediately previous token gets the grace: one two rotations old, even within 30 s of
// the latest rotation, ends the session.
func caseRefreshOldTokenWithinGraceEndsSession(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	p0, p1, p2 := rotateTwice(t, h, uid)
	next := h.listen(t)
	h.clock.advance(10 * time.Second)
	refuseRefresh(t, h, p0.RefreshToken, "a token two rotations old, within 30 s of the latest rotation")
	checkDead(t, h, p2.SessionID, "reuse of a token two rotations old ends the session")
	refuseRefresh(t, h, p2.RefreshToken, "the newest token of a session ended by reuse")
	refuseRefresh(t, h, p1.RefreshToken, "the previous token (within its grace) of a session ended by reuse")
	payload, ok := next()
	if !ok {
		t.Fatal("ending a session on reuse must be announced")
	}
	checkPayload(t, payload, uid, p2.SessionID, p0, p1, p2)
}

func caseRefreshGraceReturnsSamePair(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	p0 := mustCreate(t, h, uid)
	h.clock.advance(time.Minute)
	p1 := mustRefresh(t, h, p0.RefreshToken)

	h.clock.advance(10 * time.Second)
	p2 := mustRefresh(t, h, p0.RefreshToken)
	if p2.RefreshToken != p1.RefreshToken || p2.SessionID != p1.SessionID || !p2.RefreshExpires.Equal(p1.RefreshExpires) {
		t.Fatalf("a replay within 30 s must answer the same refresh token:\n%+v\n%+v", p1, p2)
	}
	checkAccess(t, h, p2, uid) // issued fresh, same sid

	p3 := mustRefresh(t, h, p0.RefreshToken)
	if p3.AccessToken != p2.AccessToken || p3.RefreshToken != p2.RefreshToken || p3.SessionID != p2.SessionID ||
		!p3.AccessExpires.Equal(p2.AccessExpires) || !p3.RefreshExpires.Equal(p2.RefreshExpires) {
		t.Fatalf("the same old token twice within 30 s must give identical pairs:\n%+v\n%+v", p2, p3)
	}

	h.clock.advance(20 * time.Second) // exactly 30 s after the rotation: still within the grace
	if p4 := mustRefresh(t, h, p0.RefreshToken); p4.RefreshToken != p1.RefreshToken {
		t.Fatal("the grace window includes 30 s")
	}
	// The replays did not rotate: the newest token still works and rotates normally.
	p5 := mustRefresh(t, h, p1.RefreshToken)
	if p5.RefreshToken == p1.RefreshToken {
		t.Fatal("the current token must rotate")
	}
	checkAlive(t, h, p5.SessionID, uid)
}

func caseRefreshReuseEndsSession(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	p0 := mustCreate(t, h, uid)
	h.clock.advance(time.Minute)
	p1 := mustRefresh(t, h, p0.RefreshToken)
	next := h.listen(t)

	h.clock.advance(31 * time.Second)
	refuseRefresh(t, h, p0.RefreshToken, "reuse of a retired token after 31 s")
	checkDead(t, h, p1.SessionID, "reuse ends the session")
	refuseRefresh(t, h, p1.RefreshToken, "the newest token of a session ended by reuse")

	payload, ok := next()
	if !ok {
		t.Fatal("ending a session on reuse must be announced")
	}
	checkPayload(t, payload, uid, p1.SessionID, p0, p1)
}

func caseRefreshAfter90DaysIdle(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	p0 := mustCreate(t, h, uid)
	h.clock.advance(90*day - time.Second)
	p1 := mustRefresh(t, h, p0.RefreshToken) // just inside the window
	h.clock.advance(90 * day)
	refuseRefresh(t, h, p1.RefreshToken, "a refresh token idle for 90 days")
	checkDead(t, h, p1.SessionID, "a session idle for 90 days")
}

func caseHardCap365Days(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	start := h.clock.now()
	p := mustCreate(t, h, uid)
	for _, d := range []int{80, 160, 240, 320} {
		h.clock.advance(80 * day)
		p = mustRefresh(t, h, p.RefreshToken)
		want := start.Add(time.Duration(d)*day + 90*day)
		if limit := start.Add(365 * day); want.After(limit) {
			want = limit
		}
		checkRefreshExpires(t, p, want)
	}
	h.clock.advance(44 * day) // day 364
	p = mustRefresh(t, h, p.RefreshToken)
	checkRefreshExpires(t, p, start.Add(365*day))
	h.clock.advance(day) // day 365
	refuseRefresh(t, h, p.RefreshToken, "a session past its 365-day cap")
	checkDead(t, h, p.SessionID, "a session past its 365-day cap")
}

func caseAliveAndRevoke(t *testing.T, h sessionHarness) {
	ctx := context.Background()
	uid := h.newUser(t)
	p := mustCreate(t, h, uid)
	other := mustCreate(t, h, uid)
	checkAlive(t, h, p.SessionID, uid)
	for _, bad := range []string{"", "x", "00000000-0000-4000-8000-00000000dead", p.RefreshToken} {
		checkDead(t, h, bad, "an unknown session id")
	}
	next := h.listen(t)
	if err := h.store.Revoke(ctx, p.SessionID); err != nil {
		t.Fatal(err)
	}
	checkDead(t, h, p.SessionID, "a revoked session")
	refuseRefresh(t, h, p.RefreshToken, "the refresh token of a revoked session")
	checkAlive(t, h, other.SessionID, uid)
	payload, ok := next()
	if !ok {
		t.Fatal("Revoke must be announced")
	}
	checkPayload(t, payload, uid, p.SessionID, p)

	// Revoking again, or an unknown id, does nothing and announces nothing.
	for _, id := range []string{p.SessionID, "00000000-0000-4000-8000-00000000dead", "not-a-uuid"} {
		if err := h.store.Revoke(ctx, id); err != nil {
			t.Errorf("Revoke(%q) = %v", id, err)
		}
	}
	if extra, ok := next(); ok {
		t.Errorf("nothing was revoked, yet %q was announced", extra)
	}
}

func caseRevokeAllAnnounces(t *testing.T, h sessionHarness) {
	u1, u2 := h.newUser(t), h.newUser(t)
	a, b := mustCreate(t, h, u1), mustCreate(t, h, u1)
	c := mustCreate(t, h, u2)
	next := h.listen(t)
	if err := h.store.RevokeAll(context.Background(), u1); err != nil {
		t.Fatal(err)
	}
	checkDead(t, h, a.SessionID, "RevokeAll")
	checkDead(t, h, b.SessionID, "RevokeAll")
	refuseRefresh(t, h, b.RefreshToken, "after RevokeAll")
	checkAlive(t, h, c.SessionID, u2)
	payload, ok := next()
	if !ok {
		t.Fatal("RevokeAll must be announced")
	}
	checkPayload(t, payload, u1, "", a, b)
}

func caseRevokeOthersKeepsOne(t *testing.T, h sessionHarness) {
	u1, u2 := h.newUser(t), h.newUser(t)
	keep, b, c := mustCreate(t, h, u1), mustCreate(t, h, u1), mustCreate(t, h, u1)
	d := mustCreate(t, h, u2)
	next := h.listen(t)
	if err := h.revokeOthers(t, u1, keep.SessionID); err != nil {
		t.Fatal(err)
	}
	checkAlive(t, h, keep.SessionID, u1)
	checkDead(t, h, b.SessionID, "another session of the user")
	checkDead(t, h, c.SessionID, "another session of the user")
	refuseRefresh(t, h, c.RefreshToken, "another session of the user")
	checkAlive(t, h, d.SessionID, u2)
	h.clock.advance(time.Minute)
	checkAccess(t, h, mustRefresh(t, h, keep.RefreshToken), u1)

	var heard []string
	for i := 0; i < 2; i++ {
		payload, ok := next()
		if !ok {
			t.Fatalf("each ended session must be announced, heard %d", i)
		}
		var m map[string]string
		if err := json.Unmarshal([]byte(payload), &m); err != nil {
			t.Fatal(err)
		}
		checkPayload(t, payload, u1, m["session_id"], keep, b, c)
		heard = append(heard, m["session_id"])
	}
	sort.Strings(heard)
	want := []string{b.SessionID, c.SessionID}
	sort.Strings(want)
	if heard[0] != want[0] || heard[1] != want[1] {
		t.Errorf("announced %v, want %v (never the kept session)", heard, want)
	}
	if extra, ok := next(); ok {
		t.Errorf("unexpected announcement %q", extra)
	}
}

// mustReissue rotates a session's refresh token through ReissueTx.
func mustReissue(t *testing.T, h sessionHarness, sessionID string) Pair {
	t.Helper()
	p, err := h.reissue(t, sessionID)
	if err != nil {
		t.Fatalf("ReissueTx at %v: %v", h.clock.now(), err)
	}
	return p
}

func caseReissueRotatesLikeARefresh(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	other := mustCreate(t, h, uid)
	p0 := mustCreate(t, h, uid)
	h.clock.advance(time.Hour)
	p1 := mustReissue(t, h, p0.SessionID)
	if p1.SessionID != p0.SessionID || p1.RefreshToken == p0.RefreshToken || p1.AccessToken == p0.AccessToken {
		t.Fatalf("ReissueTx must rotate the token within the same session: %+v -> %+v", p0, p1)
	}
	checkRefreshExpires(t, p1, h.clock.now().Add(90*day)) // slides like a refresh
	checkAccess(t, h, p1, uid)
	if want := expectedRefresh(t, h.key, p1.SessionID, h.salt(t, p1.SessionID), 1); p1.RefreshToken != want {
		t.Fatal("rotation 1 must be HMAC(HKDF(key), sid || salt || 1)")
	}
	checkAlive(t, h, p1.SessionID, uid)
	checkAlive(t, h, other.SessionID, uid) // another session is untouched

	// The retired token gets the grace answer of a refresh: the same new pair within 30 s.
	h.clock.advance(10 * time.Second)
	if g := mustRefresh(t, h, p0.RefreshToken); g.RefreshToken != p1.RefreshToken || g.SessionID != p1.SessionID {
		t.Fatalf("the retired token within 30 s must answer the new refresh token:\n%+v\n%+v", p1, g)
	}
	// The new token rotates normally afterwards (rotation 2).
	p2 := mustRefresh(t, h, p1.RefreshToken)
	if p2.RefreshToken == p1.RefreshToken {
		t.Fatal("the reissued token must rotate on refresh")
	}
	// A second ReissueTx rotates again (rotation 3).
	p3 := mustReissue(t, h, p0.SessionID)
	if want := expectedRefresh(t, h.key, p3.SessionID, h.salt(t, p3.SessionID), 3); p3.RefreshToken != want {
		t.Fatal("rotation 3 must be HMAC(HKDF(key), sid || salt || 3)")
	}
	// Reuse of the token retired by the first reissue, after the grace, ends the session (like a refresh).
	h.clock.advance(time.Minute)
	refuseRefresh(t, h, p0.RefreshToken, "reuse of a token retired by ReissueTx")
	checkDead(t, h, p0.SessionID, "reuse ends the session")
	checkAlive(t, h, other.SessionID, uid)
}

func caseReissueKeepsTheSessionCap(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	p := mustCreate(t, h, uid)
	created := h.clock.now()
	for i := 0; i < 4; i++ { // days 80, 160, 240, 320
		h.clock.advance(80 * day)
		p = mustReissue(t, h, p.SessionID)
	}
	h.clock.advance(40 * day) // day 360: 90 days on would pass the 365-day cap
	p = mustReissue(t, h, p.SessionID)
	checkRefreshExpires(t, p, created.Add(SessionCap))
	h.clock.advance(6 * day) // past the cap
	if _, err := h.reissue(t, p.SessionID); !errors.Is(err, ErrNoSession) {
		t.Fatalf("a session past its cap cannot be reissued: %v", err)
	}
}

func caseReissueRefusesADeadSession(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	revoked, idle := mustCreate(t, h, uid), mustCreate(t, h, uid)
	disabledUser := h.newUser(t)
	disabled := mustCreate(t, h, disabledUser)
	if err := h.store.Revoke(context.Background(), revoked.SessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := h.reissue(t, revoked.SessionID); !errors.Is(err, ErrNoSession) {
		t.Errorf("a revoked session: %v", err)
	}
	for _, id := range []string{"00000000-0000-4000-8000-0000000000ff", "not-a-uuid", ""} {
		if _, err := h.reissue(t, id); !errors.Is(err, ErrNoSession) {
			t.Errorf("session %q: %v", id, err)
		}
	}
	h.disable(t, disabledUser)
	if _, err := h.reissue(t, disabled.SessionID); !errors.Is(err, ErrNoSession) {
		t.Errorf("a disabled user's session: %v", err)
	}
	h.clock.advance(91 * day)
	if _, err := h.reissue(t, idle.SessionID); !errors.Is(err, ErrNoSession) {
		t.Errorf("a session idle past 90 days: %v", err)
	}
}

func caseRefreshDisabledUser(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	p := mustCreate(t, h, uid)
	h.disable(t, uid)
	h.clock.advance(time.Minute)
	refuseRefresh(t, h, p.RefreshToken, "a disabled user")
	checkDead(t, h, p.SessionID, "a disabled user")
	if _, err := h.store.Create(context.Background(), uid, ""); !errors.Is(err, ErrUserNotFound) {
		t.Errorf("Create for a disabled user = %v, want ErrUserNotFound", err)
	}
}

func caseRefreshRefusesGarbage(t *testing.T, h sessionHarness) {
	uid := h.newUser(t)
	p := mustCreate(t, h, uid)
	random := make([]byte, 32)
	_, _ = rand.Read(random)
	for _, bad := range []string{
		"", "nr_", "nr_x", "ns_" + strings.TrimPrefix(p.RefreshToken, "nr_"), p.AccessToken,
		"nr_" + base64.RawURLEncoding.EncodeToString(random), p.RefreshToken + "x", strings.Repeat("n", 5000),
	} {
		refuseRefresh(t, h, bad, fmt.Sprintf("garbage %.20q", bad))
	}
	checkAlive(t, h, p.SessionID, uid)
}

// checkPayload checks a revocation announcement: JSON with the user id and (unless sessionID is
// "") the session id, nothing else, and no token of the given pairs.
func checkPayload(t *testing.T, payload, userID, sessionID string, pairs ...Pair) {
	t.Helper()
	var m map[string]string
	if err := json.Unmarshal([]byte(payload), &m); err != nil {
		t.Fatalf("payload %q is not JSON: %v", payload, err)
	}
	want := map[string]string{"user_id": userID}
	if sessionID != "" {
		want["session_id"] = sessionID
	}
	if len(m) != len(want) || m["user_id"] != want["user_id"] || m["session_id"] != want["session_id"] {
		t.Fatalf("payload = %q, want ids only %v", payload, want)
	}
	for _, p := range pairs {
		if strings.Contains(payload, p.RefreshToken) || strings.Contains(payload, p.AccessToken) {
			t.Fatal("a token is in the announcement")
		}
	}
}

func TestMemCreateGivesPair(t *testing.T) { caseCreateGivesPair(t, newMemHarness(t)) }
func TestMemRefreshRotates(t *testing.T)  { caseRefreshRotates(t, newMemHarness(t)) }
func TestMemRefreshGraceReturnsSamePair(t *testing.T) {
	caseRefreshGraceReturnsSamePair(t, newMemHarness(t))
}
func TestMemRefreshReuseEndsSession(t *testing.T) { caseRefreshReuseEndsSession(t, newMemHarness(t)) }
func TestMemRefreshAfter90DaysIdle(t *testing.T)  { caseRefreshAfter90DaysIdle(t, newMemHarness(t)) }
func TestMemHardCap365Days(t *testing.T)          { caseHardCap365Days(t, newMemHarness(t)) }
func TestMemAliveAndRevoke(t *testing.T)          { caseAliveAndRevoke(t, newMemHarness(t)) }
func TestMemRevokeAllAnnounces(t *testing.T)      { caseRevokeAllAnnounces(t, newMemHarness(t)) }
func TestMemRevokeOthersKeepsOne(t *testing.T)    { caseRevokeOthersKeepsOne(t, newMemHarness(t)) }
func TestMemReissueRotatesLikeARefresh(t *testing.T) {
	caseReissueRotatesLikeARefresh(t, newMemHarness(t))
}
func TestMemReissueKeepsTheSessionCap(t *testing.T) {
	caseReissueKeepsTheSessionCap(t, newMemHarness(t))
}
func TestMemReissueRefusesADeadSession(t *testing.T) {
	caseReissueRefusesADeadSession(t, newMemHarness(t))
}
func TestMemRefreshDisabledUser(t *testing.T)   { caseRefreshDisabledUser(t, newMemHarness(t)) }
func TestMemRefreshRefusesGarbage(t *testing.T) { caseRefreshRefusesGarbage(t, newMemHarness(t)) }

func TestMemRefreshOldTokenEndsSession(t *testing.T) {
	caseRefreshOldTokenEndsSession(t, newMemHarness(t))
}

func TestMemRefreshOldTokenWithinGraceEndsSession(t *testing.T) {
	caseRefreshOldTokenWithinGraceEndsSession(t, newMemHarness(t))
}
