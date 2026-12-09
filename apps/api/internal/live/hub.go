// Package live is the WebSocket gateway (`/v1/live`, protocol in api/live-protocol.md). One server
// instance holds every socket in memory.
//
// Locking: the hub's mutex guards its maps only. The hub never calls into a socket while holding
// it (it copies what it needs first), and a socket never holds its own mutex while calling the hub,
// so the two cannot deadlock. Updates are relayed from the body service's after-commit listener,
// so nothing that rolled back is ever relayed, and always with the bytes that were stored.
package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/apperr"
	"note/api/internal/auth"
	"note/api/internal/bodysync"
	"note/api/internal/permission"
)

// Tokens verifies access tokens (auth.Tokens): signature, issuer and expiry. Any failure is an
// error; the hub never asks why.
type Tokens interface {
	Verify(token string) (auth.Claims, error)
}

// Sessions says whether a session is alive and whose it is (auth.AliveCache in front of the
// store; Listen makes the cache forget every announced revocation). apperr.ErrNoSession means
// ended; any other error is a failure of the check itself.
type Sessions interface {
	Alive(ctx context.Context, sessionID string) (userID string, err error)
}

// RevokeObserver is told about every revocation the listener receives (auth.AliveCache): Forget
// for one session, ForgetUser for every session of a user, and ForgetAll after the listener
// reconnected, when an announcement may have been missed.
type RevokeObserver interface {
	Forget(sessionID string)
	ForgetUser(userID string)
	ForgetAll()
}

// Recoverer makes a recovered copy of a deleted note for an update sent to it (task T28) and
// returns the copy's id.
type Recoverer func(ctx context.Context, scope permission.Scope, noteID string, update []byte, ref string) (string, error)

// Hub holds the sockets.
type Hub struct {
	cfg       Config
	tokens    Tokens
	sessions  Sessions
	body      *bodysync.Service
	log       *slog.Logger
	recoverer Recoverer

	nextID atomic.Uint64

	observerMu sync.Mutex
	observers  []RevokeObserver

	mu        sync.Mutex
	closed    bool
	all       map[*conn]struct{}
	unauth    map[string]int // client address -> sockets not yet authenticated
	byUser    map[string]map[*conn]struct{}
	followers map[string]map[*conn]struct{} // note id -> sockets following it
	// present: note id -> sockets whose open succeeded (synced); the presence list is built from
	// it, so a socket that is refused never shows up.
	present map[string]map[*conn]struct{}
	// announced: note id -> how many people the last presence frame listed. Presence is sent only
	// while two or more people have the note open, and once more when it drops back to one, so a
	// note edited alone sees no presence frames at all.
	announced map[string]int

	directory func(ctx context.Context, userID string) (string, error)
}

// SetDirectory sets how a socket's user is named in presence frames (their email). Without it
// presence carries user ids only.
func (h *Hub) SetDirectory(fn func(ctx context.Context, userID string) (string, error)) {
	h.directory = fn
}

// markPresent records that c has the note open and tells everyone who has it open.
func (h *Hub) markPresent(note string, c *conn) {
	h.mu.Lock()
	if _, ok := h.all[c]; !ok {
		h.mu.Unlock()
		return
	}
	set := h.present[note]
	if set == nil {
		set = map[*conn]struct{}{}
		h.present[note] = set
	}
	set[c] = struct{}{}
	h.mu.Unlock()
	h.announce(note)
}

// dropPresentLocked removes c from the note's presence; true when it was there.
func (h *Hub) dropPresentLocked(note string, c *conn) bool {
	set := h.present[note]
	if set == nil {
		return false
	}
	if _, ok := set[c]; !ok {
		return false
	}
	delete(set, c)
	if len(set) == 0 {
		delete(h.present, note)
	}
	return true
}

// cursor relays a socket's cursor to the other sockets that have the note open (P11). Only a
// socket that is present (followed and synced, so its permission was checked) may send one;
// anything else is dropped without a reply. Cursors are never stored.
func (h *Hub) cursor(note string, c *conn, data []byte) {
	h.mu.Lock()
	set := h.present[note]
	if _, ok := set[c]; !ok {
		h.mu.Unlock()
		return
	}
	targets := make([]*conn, 0, len(set))
	for other := range set {
		if other != c {
			targets = append(targets, other)
		}
	}
	h.mu.Unlock()
	if len(targets) == 0 {
		return
	}
	frame := cursorFrame(note, c.id, PresentUser{UserID: c.userID, Email: c.email}, data)
	for _, t := range targets {
		t.enqueue(frame)
	}
}

// announce sends the note's presence list (one entry per user, by email) to every socket that
// has it open, while two or more people have it open and once when that ends.
func (h *Hub) announce(note string) {
	h.mu.Lock()
	targets := make([]*conn, 0, len(h.present[note]))
	seen := map[string]bool{}
	users := []PresentUser{}
	for c := range h.present[note] {
		targets = append(targets, c)
		if !seen[c.userID] {
			seen[c.userID] = true
			users = append(users, PresentUser{UserID: c.userID, Email: c.email})
		}
	}
	before := h.announced[note]
	if len(users) < 2 && before < 2 {
		h.mu.Unlock()
		return
	}
	if len(users) == 0 {
		delete(h.announced, note)
	} else {
		h.announced[note] = len(users)
	}
	h.mu.Unlock()
	sort.Slice(users, func(i, j int) bool {
		if users[i].Email != users[j].Email {
			return users[i].Email < users[j].Email
		}
		return users[i].UserID < users[j].UserID
	})
	frame := presenceFrame(note, users)
	for _, c := range targets {
		c.enqueue(frame)
	}
}

// New makes a hub and subscribes it to the body service's committed appends. A socket signs in
// with an access token checked by tokens; from then on only its session is checked (sessions),
// so it stays open after the token expires and is closed when the session ends.
func New(cfg Config, tokens Tokens, sessions Sessions, body *bodysync.Service, log *slog.Logger) *Hub {
	h := &Hub{
		cfg: cfg.withDefaults(), tokens: tokens, sessions: sessions, body: body, log: log,
		all: map[*conn]struct{}{}, unauth: map[string]int{},
		byUser: map[string]map[*conn]struct{}{}, followers: map[string]map[*conn]struct{}{},
		present: map[string]map[*conn]struct{}{}, announced: map[string]int{},
	}
	body.OnAppend(h.relay)
	return h
}

// SetRecoverer installs the recovered-copy function used for updates sent to a deleted note.
func (h *Hub) SetRecoverer(r Recoverer) { h.recoverer = r }

// AddRevokeObserver makes the revocation listener (Listen) tell o about every revocation, before
// it closes the matching sockets.
func (h *Hub) AddRevokeObserver(o RevokeObserver) {
	h.observerMu.Lock()
	defer h.observerMu.Unlock()
	h.observers = append(h.observers, o)
}

// revoked tells the observers: sessionID "" means every session of the user, both "" means
// anything may have been revoked.
func (h *Hub) revoked(userID, sessionID string) {
	h.observerMu.Lock()
	observers := append([]RevokeObserver(nil), h.observers...)
	h.observerMu.Unlock()
	for _, o := range observers {
		switch {
		case userID == "" && sessionID == "":
			o.ForgetAll()
		case sessionID == "":
			o.ForgetUser(userID)
		default:
			o.Forget(sessionID)
		}
	}
}

func errorClass(err error) string { return fmt.Sprintf("%T", err) }

// Serve upgrades one request to a socket and runs it until it closes. addr is the client address
// (after trusted-proxy handling), used for the per-address limit on sockets before auth.
func (h *Hub) Serve(w http.ResponseWriter, r *http.Request, addr string) {
	// The HTTP server's read and write deadlines would otherwise survive the hijack and cut the
	// socket off after ReadTimeout.
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Time{})
	_ = rc.SetWriteDeadline(time.Time{})

	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		OriginPatterns:  h.cfg.OriginPatterns,
		CompressionMode: websocket.CompressionDisabled,
	})
	if err != nil {
		return // Accept has answered the request
	}
	// Backstop only: readFrame enforces MaxFrameBytes and answers 4005.
	ws.SetReadLimit(int64(h.cfg.MaxFrameBytes) + 64<<10)

	ctx, cancel := context.WithCancel(context.Background())
	c := &conn{
		hub: h, ws: ws, addr: addr, ctx: ctx, cancel: cancel,
		id:        "c" + strconv.FormatUint(h.nextID.Add(1), 10),
		following: map[string]*follow{},
		queue:     make(chan []byte, h.cfg.SendQueueFrames),
	}
	if reason := h.admit(c); reason != "" {
		cancel()
		_ = ws.Close(websocket.StatusCode(CodeLimit), reason)
		return
	}
	c.run()
	<-ctx.Done()
}

// admit registers a new, unauthenticated socket if the limits allow it.
func (h *Hub) admit(c *conn) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	switch {
	case h.closed:
		return "server shutting down"
	case len(h.all) >= h.cfg.MaxSockets:
		return "too many sockets"
	case h.unauth[c.addr] >= h.cfg.MaxUnauthPerAddr:
		return "too many sockets from this address"
	}
	h.all[c] = struct{}{}
	h.unauth[c.addr]++
	return ""
}

// authenticated moves a socket from the unauthenticated count to its user.
func (h *Hub) authenticated(c *conn) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.all[c]; !ok || h.closed {
		return false
	}
	h.dropUnauthLocked(c.addr)
	c.addr = "" // counted no more
	set := h.byUser[c.userID]
	if set == nil {
		set = map[*conn]struct{}{}
		h.byUser[c.userID] = set
	}
	set[c] = struct{}{}
	return true
}

func (h *Hub) dropUnauthLocked(addr string) {
	if addr == "" {
		return
	}
	if h.unauth[addr]--; h.unauth[addr] <= 0 {
		delete(h.unauth, addr)
	}
}

// forget removes a closed socket from every map.
func (h *Hub) forget(c *conn, notes []string) {
	var changed []string
	defer func() {
		for _, n := range changed {
			h.announce(n)
		}
	}()
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.all[c]; !ok {
		return
	}
	for _, n := range notes {
		if h.dropPresentLocked(n, c) {
			changed = append(changed, n)
		}
	}
	delete(h.all, c)
	h.dropUnauthLocked(c.addr)
	if set := h.byUser[c.userID]; set != nil {
		delete(set, c)
		if len(set) == 0 {
			delete(h.byUser, c.userID)
		}
	}
	for _, n := range notes {
		h.unfollowLocked(n, c)
	}
}

func (h *Hub) follow(note string, c *conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.all[c]; !ok {
		return
	}
	set := h.followers[note]
	if set == nil {
		set = map[*conn]struct{}{}
		h.followers[note] = set
	}
	set[c] = struct{}{}
}

func (h *Hub) unfollow(note string, c *conn) {
	h.mu.Lock()
	h.unfollowLocked(note, c)
	changed := h.dropPresentLocked(note, c)
	h.mu.Unlock()
	if changed {
		h.announce(note)
	}
}

func (h *Hub) unfollowLocked(note string, c *conn) {
	if set := h.followers[note]; set != nil {
		delete(set, c)
		if len(set) == 0 {
			delete(h.followers, note)
		}
	}
}

func (h *Hub) followersOf(note string) []*conn {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make([]*conn, 0, len(h.followers[note]))
	for c := range h.followers[note] {
		out = append(out, c)
	}
	return out
}

// relay sends a committed update to the other sockets following its note.
func (h *Hub) relay(a bodysync.Appended) {
	targets := h.followersOf(a.NoteID)
	if len(targets) == 0 {
		return
	}
	frame := updateFrame(a.NoteID, a.Data) // encoded once, shared by every target
	for _, c := range targets {
		if c.id == a.Origin {
			continue
		}
		c.relay(a.NoteID, a.Head, frame)
	}
}

// NoteGone tells every socket following the note that it is no longer available (deleted or
// purged) and stops following it there. The sockets stay open.
func (h *Hub) NoteGone(noteID string) {
	for _, c := range h.followersOf(noteID) {
		c.deny(noteID)
	}
}

// NoteRevoked tells a user's sockets that follow the note that their access ended (a share was
// revoked or left, or the team it came through ended) and stops following it there (P4, S9).
// Other users' sockets are not touched. The sockets stay open.
func (h *Hub) NoteRevoked(noteID, userID string) {
	for _, c := range h.followersOf(noteID) {
		if c.userID == userID {
			c.deny(noteID)
		}
	}
}

// CloseSessions closes the sockets of a user with 4002: only those of one session when sessionID is
// set, otherwise all of them.
func (h *Hub) CloseSessions(userID, sessionID string) {
	h.mu.Lock()
	var targets []*conn
	for c := range h.byUser[userID] {
		if sessionID == "" || c.sessionID == sessionID {
			targets = append(targets, c)
		}
	}
	h.mu.Unlock()
	for _, c := range targets {
		c.close(CodeSessionEnded, "session ended")
	}
}

// Count is the number of open sockets (for tests and logs).
func (h *Hub) Count() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.all)
}

// Shutdown refuses new sockets and closes every open one with 1001.
func (h *Hub) Shutdown() {
	h.mu.Lock()
	h.closed = true
	targets := make([]*conn, 0, len(h.all))
	for c := range h.all {
		targets = append(targets, c)
	}
	h.mu.Unlock()
	for _, c := range targets {
		c.close(CodeGoingAway, "server shutting down")
	}
}

// revalidateAll re-checks every authenticated socket's session now (after the notification
// listener reconnected, a revocation may have been missed).
func (h *Hub) revalidateAll() {
	h.mu.Lock()
	var targets []*conn
	for _, set := range h.byUser {
		for c := range set {
			targets = append(targets, c)
		}
	}
	h.mu.Unlock()
	for _, c := range targets {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		userID, err := h.sessions.Alive(ctx, c.sessionID)
		cancel()
		if err == nil && userID != c.userID || err != nil && isNoSession(err) {
			c.close(CodeSessionEnded, "session ended")
		}
	}
}

// Listen subscribes to session revocations (auth.RevokeChannel) on its own database connection
// and closes the matching sockets at once. It returns after the first LISTEN succeeded and keeps
// listening, reconnecting after errors, until ctx ends.
func (h *Hub) Listen(ctx context.Context, pool *pgxpool.Pool) error {
	pc, err := listen(ctx, pool)
	if err != nil {
		return err
	}
	go func() {
		for {
			h.waitNotifications(ctx, pc)
			pc.Release()
			for {
				if ctx.Err() != nil {
					return
				}
				select {
				case <-ctx.Done():
					return
				case <-time.After(time.Second):
				}
				if pc, err = listen(ctx, pool); err == nil {
					h.revoked("", "") // announcements may have been missed while away
					h.revalidateAll()
					break
				}
				h.log.Warn("live: cannot listen for session revocations, retrying", "error_class", errorClass(err))
			}
		}
	}()
	return nil
}

func listen(ctx context.Context, pool *pgxpool.Pool) (*pgxpool.Conn, error) {
	pc, err := pool.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	if _, err := pc.Exec(ctx, "LISTEN "+auth.RevokeChannel); err != nil {
		pc.Release()
		return nil, err
	}
	return pc, nil
}

func (h *Hub) waitNotifications(ctx context.Context, pc *pgxpool.Conn) {
	for {
		n, err := pc.Conn().WaitForNotification(ctx)
		if err != nil {
			return
		}
		var msg struct {
			UserID    string `json:"user_id"`
			SessionID string `json:"session_id"`
		}
		if json.Unmarshal([]byte(n.Payload), &msg) != nil || msg.UserID == "" {
			continue
		}
		h.revoked(msg.UserID, msg.SessionID)
		h.CloseSessions(msg.UserID, msg.SessionID)
	}
}

func isNoSession(err error) bool { return errors.Is(err, apperr.ErrNoSession) }
