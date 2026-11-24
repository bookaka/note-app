package live

import (
	"bytes"
	"context"
	"errors"
	"io"
	"sync"
	"time"

	"github.com/coder/websocket"

	"note/api/internal/apperr"
	"note/api/internal/bodysync"
	"note/api/internal/clientversion"
	"note/api/internal/permission"
)

// follow is one note a socket follows. While the note's sync is being sent, relayed updates are
// held back so they cannot overtake it.
type follow struct {
	syncing bool
	held    []held
}

type held struct {
	head  int64
	frame []byte
}

// maxHeld bounds the relays held back during one sync; a socket that would need more is closed
// (it reconnects and syncs again).
const maxHeld = 256

// conn is one socket. Its reader goroutine handles the client's frames one at a time (so a
// client's updates are stored in the order it sent them); its writer goroutine drains the queue.
type conn struct {
	hub  *Hub
	ws   *websocket.Conn
	id   string
	addr string

	ctx    context.Context
	cancel context.CancelFunc

	// Set once by the reader at authentication, read afterwards. The token itself is not kept.
	userID    string
	email     string // for presence frames ("" when unknown)
	sessionID string
	scope     permission.Scope
	checkedAt time.Time

	mu        sync.Mutex
	following map[string]*follow
	queue     chan []byte
	queued    int // bytes waiting in queue
	closing   bool
	closeOnce sync.Once
}

// enqueue adds a frame to the send queue without blocking. A full queue closes the socket (4006):
// a client that cannot keep up must not hold up the server or other sockets.
func (c *conn) enqueue(frame []byte) {
	c.mu.Lock()
	ok := c.enqueueLocked(frame)
	c.mu.Unlock()
	if !ok {
		c.close(CodeLimit, "send queue overflow")
	}
}

func (c *conn) enqueueLocked(frame []byte) bool {
	if c.closing {
		return true
	}
	if c.queued+len(frame) > c.hub.cfg.SendQueueBytes {
		return false
	}
	select {
	case c.queue <- frame:
		c.queued += len(frame)
		return true
	default:
		return false
	}
}

// writer sends queued frames until the socket closes.
func (c *conn) writer() {
	for {
		select {
		case <-c.ctx.Done():
			return
		case frame := <-c.queue:
			c.mu.Lock()
			c.queued -= len(frame)
			c.mu.Unlock()
			ctx, cancel := context.WithTimeout(c.ctx, c.hub.cfg.WriteTimeout)
			err := c.ws.Write(ctx, websocket.MessageText, frame)
			cancel()
			if err != nil {
				c.close(CodeLimit, "write failed")
				return
			}
		}
	}
}

// close ends the socket once, with a close code and a short reason (never content).
func (c *conn) close(code int, reason string) {
	c.closeOnce.Do(func() {
		c.mu.Lock()
		c.closing = true
		notes := make([]string, 0, len(c.following))
		for n := range c.following {
			notes = append(notes, n)
		}
		c.following = map[string]*follow{}
		c.mu.Unlock()
		c.hub.forget(c, notes)
		c.hub.log.Info("live socket closed", "conn", c.id, "user_id", c.userID, "close_code", code, "reason", reason)
		go func() {
			// The close handshake waits for the peer (at most a few seconds); never block the caller.
			_ = c.ws.Close(websocket.StatusCode(code), reason)
			c.cancel()
		}()
	})
}

// readFrame reads one text frame, holding it to the frame limit itself so an oversized frame is
// answered with 4005 (the library's own limit, set a little higher, is only a backstop).
func (c *conn) readFrame(ctx context.Context) ([]byte, error) {
	typ, r, err := c.ws.Reader(ctx)
	if err != nil {
		return nil, err
	}
	if typ != websocket.MessageText {
		return nil, errBadFrame
	}
	var buf bytes.Buffer
	n, err := io.Copy(&buf, io.LimitReader(r, int64(c.hub.cfg.MaxFrameBytes)+1))
	if err != nil {
		return nil, err
	}
	if n > int64(c.hub.cfg.MaxFrameBytes) {
		return nil, errTooBig
	}
	return buf.Bytes(), nil
}

var errTooBig = errors.New("live: frame too large")

// run is the socket's reader: authentication, then one frame at a time.
func (c *conn) run() {
	defer c.close(CodeGoingAway, "reader ended")
	if !c.authenticate() {
		return
	}
	go c.writer()
	limiter := newBucket(c.hub.cfg.FramesPerSecond, c.hub.cfg.Now())
	for {
		raw, err := c.readFrame(c.ctx)
		if err != nil {
			c.closeForReadError(err)
			return
		}
		if !limiter.take(c.hub.cfg.Now()) {
			c.close(CodeLimit, "rate limited")
			return
		}
		f, err := parseFrame(raw)
		if err != nil || f.t == "auth" {
			c.close(CodeInvalidFrame, "invalid frame")
			return
		}
		if !c.sessionStillValid() {
			return
		}
		c.handle(f)
	}
}

func (c *conn) closeForReadError(err error) {
	switch {
	case errors.Is(err, errTooBig):
		c.close(CodeInvalidFrame, "frame too large")
	case errors.Is(err, errBadFrame):
		c.close(CodeInvalidFrame, "invalid frame")
	case websocket.CloseStatus(err) != -1:
		c.close(int(websocket.CloseStatus(err)), "closed by client")
	default:
		c.close(CodeGoingAway, "connection lost")
	}
}

// authenticate waits for the auth frame. It reports whether the socket may continue.
func (c *conn) authenticate() bool {
	// A timer, not a read deadline: the library tears the connection down without a close code
	// when a read's context expires.
	timer := time.AfterFunc(c.hub.cfg.AuthTimeout, func() { c.close(CodeAuthFailed, "auth timeout") })
	raw, err := c.readFrame(c.ctx)
	if !timer.Stop() {
		return false // the timer fired and closed the socket
	}
	if err != nil {
		c.closeForReadError(err)
		return false
	}
	f, err := parseFrame(raw)
	if err != nil || f.t != "auth" {
		c.close(CodeInvalidFrame, "auth must come first")
		return false
	}
	if min := c.hub.cfg.MinAppVersion; min != "" {
		older, ok := clientversion.Older(f.clientVersion, min)
		if !ok || older {
			c.close(CodeUpgradeRequire, "upgrade required")
			return false
		}
	}
	// The access token is checked here only: signature, issuer and expiry, then that its session
	// is alive and belongs to the token's user (as the HTTP API does). From then on the socket
	// follows the session, not the token, so it outlives the token's 15 minutes.
	claims, err := c.hub.tokens.Verify(f.token)
	if err != nil {
		c.close(CodeAuthFailed, "invalid token")
		return false
	}
	lctx, lcancel := context.WithTimeout(c.ctx, 3*time.Second)
	userID, err := c.hub.sessions.Alive(lctx, claims.SessionID)
	lcancel()
	switch {
	case err != nil && !errors.Is(err, apperr.ErrNoSession):
		c.close(CodeInternal, "session check failed")
		return false
	case err != nil, userID == "", userID != claims.UserID:
		c.close(CodeAuthFailed, "invalid token")
		return false
	}
	scope, err := permission.ScopeFor(userID)
	if err != nil {
		c.close(CodeAuthFailed, "invalid token")
		return false
	}
	c.userID, c.sessionID, c.scope = userID, claims.SessionID, scope
	if c.hub.directory != nil {
		// The name others see in presence. A failed lookup is not fatal: presence shows the id.
		dctx, dcancel := context.WithTimeout(c.ctx, 2*time.Second)
		if email, err := c.hub.directory(dctx, userID); err == nil {
			c.email = email
		}
		dcancel()
	}
	if !c.hub.authenticated(c) {
		return false
	}
	// A revocation announced between the check above and the registration found no socket to
	// close; checking once more after registering closes that gap (the announcement made the
	// session cache forget the session, so this asks the store). checkedAt is still zero here.
	return c.sessionStillValid()
}

// sessionStillValid re-checks the socket's session at most once per cache period. The access
// token it signed in with is not checked again: it may have expired long ago.
func (c *conn) sessionStillValid() bool {
	now := c.hub.cfg.Now()
	if now.Sub(c.checkedAt) < c.hub.cfg.SessionCache {
		return true
	}
	ctx, cancel := context.WithTimeout(c.ctx, 3*time.Second)
	userID, err := c.hub.sessions.Alive(ctx, c.sessionID)
	cancel()
	switch {
	case errors.Is(err, apperr.ErrNoSession), err == nil && userID != c.userID:
		c.close(CodeSessionEnded, "session ended")
		return false
	case err != nil:
		// A database failure is not "your session ended": the client would sign out for nothing.
		c.close(CodeInternal, "session check failed")
		return false
	}
	c.checkedAt = now
	return true
}

func (c *conn) handle(f parsed) {
	switch f.t {
	case "ping":
		c.enqueue(pongFrame)
	case "open":
		c.open(f.note, f.sv)
	case "close_note":
		c.unfollow(f.note)
	case "update":
		c.update(f.note, f.data, f.ref)
	case "cursor":
		c.hub.cursor(f.note, c, f.data)
	}
}

func (c *conn) isFollowing(note string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.following[note] != nil
}

// open follows a note: register first (relays are held back), read the state, send the sync,
// then release what arrived meanwhile. So no update committed in between can be missed.
func (c *conn) open(note string, sv []byte) {
	c.mu.Lock()
	if c.closing {
		c.mu.Unlock()
		return
	}
	f := &follow{syncing: true}
	c.following[note] = f
	c.mu.Unlock()
	c.hub.follow(note, c)

	parts, head, err := c.hub.body.Sync(c.ctx, c.scope, note, sv)
	if err != nil {
		if c.isDenial(err) {
			c.deny(note)
			return
		}
		c.hub.log.Error("live sync failed", "conn", c.id, "error_class", errorClass(err))
		c.close(CodeInternal, "sync failed")
		return
	}
	c.mu.Lock()
	ok := true
	if c.following[note] == f { // still followed (not denied or closed meanwhile)
		for i, p := range parts {
			h := head
			if i < len(parts)-1 {
				h = 0 // only the last frame carries the head
			}
			ok = ok && c.enqueueLocked(syncFrame(note, p, h))
		}
		for _, r := range f.held {
			if r.head > head {
				ok = ok && c.enqueueLocked(r.frame)
			}
		}
		f.syncing, f.held = false, nil
	}
	synced := c.following[note] == f
	c.mu.Unlock()
	if !ok {
		c.close(CodeLimit, "send queue overflow")
		return
	}
	if synced {
		c.hub.markPresent(note, c) // only after a successful sync: a refused socket never shows
	}
}

func (c *conn) isDenial(err error) bool {
	return errors.Is(err, permission.ErrForbiddenOrMissing) || errors.Is(err, permission.ErrDeleted) || errors.Is(err, permission.ErrPurged)
}

// unfollow stops following a note, without a frame.
func (c *conn) unfollow(note string) {
	c.mu.Lock()
	_, had := c.following[note]
	delete(c.following, note)
	c.mu.Unlock()
	if had {
		c.hub.unfollow(note, c)
	}
}

// deny tells the client a note cannot be followed and stops following it.
func (c *conn) deny(note string) {
	c.unfollow(note)
	c.enqueue(deniedFrame(note))
}

// relay queues another device's update for a followed note.
func (c *conn) relay(note string, head int64, frame []byte) {
	c.mu.Lock()
	f := c.following[note]
	ok := true
	switch {
	case f == nil:
	case f.syncing:
		if len(f.held) >= maxHeld {
			ok = false
		} else {
			f.held = append(f.held, held{head: head, frame: frame})
		}
	default:
		ok = c.enqueueLocked(frame)
	}
	c.mu.Unlock()
	if !ok {
		c.close(CodeLimit, "send queue overflow")
	}
}

// update appends a client update to a followed note.
func (c *conn) update(note string, data []byte, ref string) {
	if !c.isFollowing(note) {
		c.enqueue(deniedFrame(note))
		return
	}
	res, err := c.hub.body.Append(c.ctx, c.scope, note, data, ref, c.id)
	switch {
	case err == nil:
		c.enqueue(ackFrame(ref, res.Head))
	case errors.Is(err, bodysync.ErrInvalidUpdate):
		c.enqueue(rejectedFrame(note, ref, ReasonInvalid, ""))
	case errors.Is(err, bodysync.ErrTooLarge):
		c.enqueue(rejectedFrame(note, ref, ReasonTooLarge, ""))
	case errors.Is(err, permission.ErrDeleted):
		recovered := ""
		if c.hub.recoverer != nil {
			id, rerr := c.hub.recoverer(c.ctx, c.scope, note, data, ref)
			if rerr != nil && !c.isDenial(rerr) {
				c.hub.log.Error("live recovered copy failed", "conn", c.id, "error_class", errorClass(rerr))
			}
			recovered = id
		}
		c.enqueue(rejectedFrame(note, ref, ReasonDeleted, recovered))
		c.deny(note)
	case errors.Is(err, permission.ErrPurged):
		c.enqueue(rejectedFrame(note, ref, ReasonPurged, ""))
		c.deny(note)
	case errors.Is(err, permission.ErrForbiddenOrMissing):
		c.deny(note)
	default:
		c.hub.log.Error("live append failed", "conn", c.id, "error_class", errorClass(err))
		c.close(CodeInternal, "append failed")
	}
}
