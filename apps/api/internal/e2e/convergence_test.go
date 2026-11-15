//go:build integration

package e2e_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"math/rand"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	ygo "github.com/Deln0r/ygo"
	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/auth"
	"note/api/internal/bodysync"
	"note/api/internal/e2e/fakenet"
	"note/api/internal/httpapi"
	"note/api/internal/live"
	"note/api/internal/logx"
	"note/api/internal/notes"
	"note/api/internal/permission"
	"note/api/internal/testdb"
	"note/api/internal/yjs"
)

const sharedNote = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"

// stack is the whole server in one process, behind a real HTTP listener.
type stack struct {
	pool     *pgxpool.Pool
	sessions *auth.PGSessions
	tokens   *auth.Tokens
	alive    *auth.AliveCache
	body     *bodysync.Service
	hub      *live.Hub
	url      string
	userID   string
}

func newStack(t *testing.T) *stack {
	t.Helper()
	pool := testdb.New(t)
	sessions, key := newSessions(t, pool)
	tokens, alive := accessFor(t, key, sessions)
	log := logx.New(io.Discard, slog.LevelError)
	authz := permission.New()
	body := bodysync.New(pool, authz, yjs.New())
	// The devices push many updates quickly when they reconnect; the rate limit is not under test.
	hub := live.New(live.Config{FramesPerSecond: 10000}, tokens, alive, body, log)
	hub.AddRevokeObserver(alive)
	router := httpapi.NewRouter(httpapi.Deps{
		DB: pool, Tokens: tokens, Sessions: alive, Logger: log, ServerVersion: "test",
		Notes: notes.New(pool, authz), Body: body, Live: hub,
	})
	srv := httptest.NewServer(router.Handler())
	t.Cleanup(func() {
		hub.Shutdown()
		srv.Close()
	})
	s := &stack{pool: pool, sessions: sessions, tokens: tokens, alive: alive, body: body, hub: hub, url: "ws" + strings.TrimPrefix(srv.URL, "http") + "/v1/live"}
	if err := pool.QueryRow(context.Background(),
		`INSERT INTO users (email, username, password_hash) VALUES ('me@example.test', 'me', 'unused') RETURNING id::text`).Scan(&s.userID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(), `INSERT INTO notes (id, owner_id) VALUES ($1, $2)`, sharedNote, s.userID); err != nil {
		t.Fatal(err)
	}
	return s
}

type pending struct {
	ref  string
	data []byte
}

// simDevice is a simulated app: a Yjs document, an outbox of updates not yet acknowledged, and a
// socket whose frames pass through a fake network in both directions.
type simDevice struct {
	t      *testing.T
	name   string
	stack  *stack
	token  string
	rng    *rand.Rand
	faults fakenet.Faults
	seed   int64

	mu      sync.Mutex
	doc     *ygo.Doc
	outbox  []pending
	markers []string
	edits   int
	errs    []string

	ws       *websocket.Conn
	up, down *fakenet.Pipe
}

func newDevice(t *testing.T, s *stack, name string, seed int64) *simDevice {
	pair, err := s.sessions.Create(context.Background(), s.userID, name)
	if err != nil {
		t.Fatal(err)
	}
	tok := pair.AccessToken
	return &simDevice{t: t, name: name, stack: s, token: tok, rng: rand.New(rand.NewSource(seed)), seed: seed, doc: ygo.NewDoc()}
}

func (d *simDevice) fail(format string, args ...any) {
	d.mu.Lock()
	d.errs = append(d.errs, d.name+": "+fmt.Sprintf(format, args...))
	d.mu.Unlock()
}

func updateFrameJSON(note, ref string, data []byte) []byte {
	raw, _ := json.Marshal(map[string]string{"t": "update", "note": note, "ref": ref, "data": base64.StdEncoding.EncodeToString(data)})
	return raw
}

// connect opens a socket, signs in and opens the note with the device's state vector. The handshake
// (auth, open, sync) is reliable, as a connection either comes up or does not; the data frames that
// follow go through the fake network. Then every unacknowledged update is sent again.
func (d *simDevice) connect() {
	d.t.Helper()
	if err := d.tryConnect(); err != nil {
		d.t.Fatalf("%s: %v", d.name, err)
	}
}

// tryConnect is connect for use from other goroutines: it returns the error instead of failing.
func (d *simDevice) tryConnect() (err error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, d.stack.url, nil)
	if err != nil {
		return fmt.Errorf("dial: %w", err)
	}
	ws.SetReadLimit(64 << 20)
	defer func() {
		if err != nil {
			_ = ws.CloseNow()
		}
	}()
	write := func(v any) error {
		raw, _ := json.Marshal(v)
		return ws.Write(ctx, websocket.MessageText, raw)
	}
	d.mu.Lock()
	sv := ygo.EncodeStateVector(d.doc)
	d.mu.Unlock()
	if err := write(map[string]string{"t": "auth", "token": d.token}); err != nil {
		return err
	}
	if err := write(map[string]string{"t": "open", "note": sharedNote, "sv": base64.StdEncoding.EncodeToString(sv)}); err != nil {
		return err
	}
	for {
		_, raw, err := ws.Read(ctx)
		if err != nil {
			return fmt.Errorf("waiting for sync: %w", err)
		}
		var f struct {
			T, Data string
		}
		_ = json.Unmarshal(raw, &f)
		if f.T == "sync" {
			d.apply(f.Data)
			break
		}
	}
	d.seed++
	d.up = fakenet.NewPipe(d.seed*1000+1, func(frame []byte) {
		wctx, wcancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer wcancel()
		_ = ws.Write(wctx, websocket.MessageText, frame) // a write on a closed socket is a lost frame
	})
	d.down = fakenet.NewPipe(d.seed*1000+2, d.onFrame)
	d.up.SetFaults(d.faults)
	d.down.SetFaults(d.faults)
	d.ws = ws
	down := d.down
	go func() {
		for {
			_, raw, err := ws.Read(context.Background())
			if err != nil {
				return
			}
			down.Send(raw)
		}
	}()
	d.mu.Lock()
	resend := append([]pending(nil), d.outbox...)
	d.mu.Unlock()
	for _, p := range resend {
		d.up.Send(updateFrameJSON(sharedNote, p.ref, p.data))
	}
	return nil
}

// disconnect cuts the connection; whatever was in flight is lost.
func (d *simDevice) disconnect() {
	if d.ws == nil {
		return
	}
	d.up.Close()
	d.down.Close()
	_ = d.ws.CloseNow()
	d.ws, d.up, d.down = nil, nil, nil
}

func (d *simDevice) setFaults(f fakenet.Faults) {
	d.faults = f
	if d.up != nil {
		d.up.SetFaults(f)
		d.down.SetFaults(f)
	}
}

func (d *simDevice) apply(b64 string) {
	data, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		d.fail("server sent bad base64")
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := ygo.ApplyUpdate(d.doc, data); err != nil {
		d.errs = append(d.errs, d.name+": apply failed")
	}
}

func (d *simDevice) onFrame(raw []byte) {
	var f struct {
		T, Data, Ref, Reason string
	}
	if json.Unmarshal(raw, &f) != nil {
		d.fail("server frame is not JSON")
		return
	}
	switch f.T {
	case "sync", "update":
		d.apply(f.Data)
	case "ack":
		d.mu.Lock()
		for i, p := range d.outbox {
			if p.ref == f.Ref {
				d.outbox = append(d.outbox[:i], d.outbox[i+1:]...)
				break
			}
		}
		d.mu.Unlock()
	default:
		d.fail("unexpected frame %s", raw)
	}
}

// edit inserts a unique marker at a random place between markers (never inside one) of the
// note's first paragraph, the way a person types into the same paragraph on two devices. The
// first edit of an empty document creates the paragraph.
func (d *simDevice) edit() {
	d.mu.Lock()
	d.edits++
	marker := fmt.Sprintf("[%s%d]", d.name, d.edits)
	sv := ygo.EncodeStateVector(d.doc)
	txn := d.doc.WriteTxn()
	frag := ygo.XmlFragmentIn(txn, "content")
	var text *ygo.XmlText
	if p, ok := frag.Get(0).(*ygo.XmlElement); ok {
		text, _ = p.Get(0).(*ygo.XmlText)
	}
	if text == nil {
		para := frag.InsertXmlElement(txn, 0, "paragraph")
		text = para.InsertXmlText(txn, 0)
	}
	cur := text.String()
	var spots []int
	depth := 0
	for i := 0; i <= len(cur); i++ {
		if depth == 0 {
			spots = append(spots, i)
		}
		if i < len(cur) {
			switch cur[i] {
			case '[':
				depth++
			case ']':
				depth--
			}
		}
	}
	if err := text.Insert(txn, uint64(spots[d.rng.Intn(len(spots))]), marker); err != nil {
		d.errs = append(d.errs, d.name+": insert failed")
	}
	txn.Commit()
	update, err := ygo.EncodeDiff(d.doc, sv)
	if err != nil {
		d.errs = append(d.errs, d.name+": diff failed")
	}
	ref := fmt.Sprintf("%s-%d", d.name, d.edits)
	d.outbox = append(d.outbox, pending{ref: ref, data: update})
	d.markers = append(d.markers, marker)
	up := d.up
	d.mu.Unlock()
	if up != nil {
		up.Send(updateFrameJSON(sharedNote, ref, update))
	}
}

func (d *simDevice) outboxLen() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.outbox)
}

// settle reconnects over a perfect network and waits until the server acknowledged everything.
func (d *simDevice) settle() {
	d.t.Helper()
	d.disconnect()
	d.setFaults(fakenet.Faults{})
	d.connect()
	deadline := time.Now().Add(20 * time.Second)
	for d.outboxLen() > 0 {
		if time.Now().After(deadline) {
			d.t.Fatalf("%s: %d updates never acknowledged", d.name, d.outboxLen())
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (d *simDevice) state() ([]byte, string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	state := ygo.EncodeStateAsUpdate(d.doc)
	txn := d.doc.WriteTxn()
	defer txn.Commit()
	frag := ygo.XmlFragmentIn(txn, "content")
	if p, ok := frag.Get(0).(*ygo.XmlElement); ok {
		if text, ok := p.Get(0).(*ygo.XmlText); ok {
			return state, text.String()
		}
	}
	return state, ""
}

// converge brings every device fully up to date: two rounds of settle, so each one also receives
// what the others pushed in the first round.
func converge(t *testing.T, devs ...*simDevice) {
	t.Helper()
	for round := 0; round < 2; round++ {
		for _, d := range devs {
			d.settle()
		}
	}
	time.Sleep(100 * time.Millisecond) // the last relays of round two
}

// checkConverged asserts that every device holds the same text, that every marker typed anywhere is
// there exactly once, that the server's stored body says the same, and (when Node is available)
// that JS Yjs with the editor schema reads every device's state as the same document.
func checkConverged(t *testing.T, s *stack, devs ...*simDevice) {
	t.Helper()
	var states []string
	var markers []string
	_, want := devs[0].state()
	for _, d := range devs {
		d.mu.Lock()
		errs := append([]string(nil), d.errs...)
		markers = append(markers, d.markers...)
		d.mu.Unlock()
		for _, e := range errs {
			t.Error(e)
		}
		state, text := d.state()
		if text != want {
			t.Errorf("%s has %q, %s has %q", d.name, text, devs[0].name, want)
		}
		states = append(states, base64.StdEncoding.EncodeToString(state))
	}
	for _, m := range markers {
		if n := strings.Count(want, m); n != 1 {
			t.Errorf("marker %s appears %d times in %q", m, n, want)
		}
	}
	// The server's stored body, merged, has the same text.
	scope, _ := permission.ScopeFor(s.userID)
	st, err := s.body.Read(context.Background(), scope, sharedNote)
	if err != nil {
		t.Fatal(err)
	}
	merged, err := yjs.New().Merge(st.Parts())
	if err != nil {
		t.Fatal(err)
	}
	if text, err := yjs.New().PlainText(merged, "content"); err != nil || text != want {
		t.Errorf("the server's body reads %q (err %v), devices have %q", text, err, want)
	}
	states = append(states, base64.StdEncoding.EncodeToString(merged))
	jsCompare(t, states, markers)
}

func jsCompare(t *testing.T, states, markers []string) {
	t.Helper()
	root, err := filepath.Abs(filepath.Join("..", "..", "..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	tsx := filepath.Join(root, "node_modules", "tsx", "dist", "cli.mjs")
	if _, err := os.Stat(tsx); err != nil {
		t.Log("node_modules/tsx is not installed; the JS read-back is skipped")
		return
	}
	file := filepath.Join(t.TempDir(), "states.json")
	raw, _ := json.Marshal(map[string]any{"states": states, "markers": markers})
	if err := os.WriteFile(file, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("node", tsx, filepath.Join(root, "apps", "mobile", "src", "yjs-fixtures", "compare-states.ts"), file)
	cmd.Dir = filepath.Join(root, "apps", "mobile")
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "ALL OK") {
		t.Fatalf("JS Yjs does not read the devices' states as one document: %v\n%s", err, out)
	}
}

// AR6.AC2: two devices edit the same paragraph while the network drops, delays and reorders their
// frames; one goes offline and keeps editing; both reconnect and end with identical documents
// holding every edit once. Ten seeds give ten different runs of faults.
func TestTwoDevicesConvergeOverALossyNetwork(t *testing.T) {
	for seed := int64(1); seed <= 10; seed++ {
		t.Run(fmt.Sprintf("seed%d", seed), func(t *testing.T) {
			s := newStack(t)
			phone := newDevice(t, s, "P", seed*10+1)
			laptop := newDevice(t, s, "L", seed*10+2)
			phone.connect()
			phone.edit() // creates the paragraph
			phone.settle()
			laptop.connect()

			lossy := fakenet.Faults{Drop: 0.15, Reorder: 0.2, MaxDelay: 15 * time.Millisecond}
			phone.setFaults(lossy)
			laptop.setFaults(lossy)
			for i := 0; i < 15; i++ {
				phone.edit()
				laptop.edit()
				time.Sleep(time.Duration(phone.rng.Intn(10)) * time.Millisecond)
			}
			// The laptop goes offline and keeps typing; the phone keeps typing online.
			laptop.disconnect()
			for i := 0; i < 10; i++ {
				laptop.edit()
				phone.edit()
			}
			// A short outage for the phone too, then both come back on a still lossy network.
			phone.disconnect()
			phone.edit()
			phone.connect()
			laptop.connect()
			for i := 0; i < 5; i++ {
				phone.edit()
				laptop.edit()
			}
			converge(t, phone, laptop)
			checkConverged(t, s, phone, laptop)
		})
	}
}

// AR6.AC6: the same five devices reconnect at once, each with offline edits to push; nothing is
// lost or duplicated.
func TestAReconnectStormOfFiveDevicesLosesAndDuplicatesNothing(t *testing.T) {
	s := newStack(t)
	var devs []*simDevice
	for i := 0; i < 5; i++ {
		devs = append(devs, newDevice(t, s, fmt.Sprintf("D%d-", i+1), int64(100+i)))
	}
	devs[0].connect()
	devs[0].edit()
	devs[0].settle()
	for _, d := range devs[1:] {
		d.connect()
	}
	for _, d := range devs {
		d.edit()
	}
	time.Sleep(200 * time.Millisecond)
	// Everyone drops off (a server restart or a dead access point) and keeps editing offline.
	for _, d := range devs {
		d.disconnect()
	}
	for _, d := range devs {
		for i := 0; i < 8; i++ {
			d.edit()
		}
	}
	// All five come back at the same moment, and some acks are lost on the way.
	var retries atomic.Int32
	var wg sync.WaitGroup
	start := make(chan struct{})
	for _, d := range devs {
		d.setFaults(fakenet.Faults{Drop: 0.1, MaxDelay: 5 * time.Millisecond})
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			// Like the app: a socket refused at connect (4006, too many from one address) retries
			// after a short random wait.
			for try := 1; ; try++ {
				err := d.tryConnect()
				if err == nil {
					return
				}
				if try == 20 || websocket.CloseStatus(err) != live.CodeLimit {
					d.fail("reconnect: %v", err)
					return
				}
				d.mu.Lock()
				delay := time.Duration(20+d.rng.Intn(80)) * time.Millisecond
				d.mu.Unlock()
				retries.Add(1)
				time.Sleep(delay)
			}
		}()
	}
	close(start)
	wg.Wait()
	t.Logf("sockets refused at connect and retried: %d", retries.Load())
	time.Sleep(300 * time.Millisecond)
	converge(t, devs...)
	checkConverged(t, s, devs...)
}
