//go:build integration

// Package e2e holds scripted end-to-end tests that drive the whole HTTP stack in one process.
package e2e_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"math/rand"
	"net/http"
	"os"
	"sort"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"

	"note/api/internal/apitest"
	"note/api/internal/auth"
	"note/api/internal/httpapi"
	"note/api/internal/logx"
	"note/api/internal/notes"
	"note/api/internal/permission"
	"note/api/internal/testdb"
)

const (
	devices      = 5
	notesPerDev  = 6
	editsPerNote = 2
	password     = "correct horse battery"
)

// pollEvery is how often every device polls. The app polls every few seconds; the default here is
// shorter so the test is quick. POLL_EVERY=3s runs it at the real interval.
var pollEvery = func() time.Duration {
	if raw := os.Getenv("POLL_EVERY"); raw != "" {
		if d, err := time.ParseDuration(raw); err == nil && d > 0 {
			return d
		}
	}
	return 250 * time.Millisecond
}()

type feedRow struct {
	Seq     int64  `json:"seq"`
	Kind    string `json:"kind"`
	NoteID  string `json:"note_id"`
	Version int64  `json:"version"`
	Note    *struct {
		Title   string `json:"title"`
		Version int64  `json:"version"`
	} `json:"note"`
}

type device struct {
	name    string
	account string
	client  *apitest.Client
	mu      sync.Mutex
	cursor  int64
	view    map[string]int64     // note id -> newest version seen
	seen    map[string]time.Time // "id@version" -> first time a poll returned that row
	seqs    []int64              // every sequence number received, in arrival order
}

// poll reads the feed until the device has caught up with the server.
func (d *device) poll(t *testing.T) {
	for {
		d.mu.Lock()
		cursor := d.cursor
		d.mu.Unlock()
		resp := d.client.Do("GET", "/v1/changes?limit=200&cursor="+fmt.Sprint(cursor), nil)
		if resp.Status != 200 {
			t.Errorf("%s poll: %d %s", d.name, resp.Status, resp.Body)
			return
		}
		var out struct {
			Changes    []feedRow `json:"changes"`
			NextCursor int64     `json:"next_cursor"`
			HasMore    bool      `json:"has_more"`
		}
		if err := json.Unmarshal(resp.Body, &out); err != nil {
			t.Errorf("%s poll body: %v", d.name, err)
			return
		}
		now := time.Now()
		d.mu.Lock()
		for _, c := range out.Changes {
			v := c.Version
			if c.Note != nil && c.Note.Version > v {
				v = c.Note.Version
			}
			if v > d.view[c.NoteID] {
				d.view[c.NoteID] = v
			}
			key := fmt.Sprintf("%s@%d", c.NoteID, c.Version)
			if _, ok := d.seen[key]; !ok {
				d.seen[key] = now
			}
			d.seqs = append(d.seqs, c.Seq)
		}
		d.cursor = out.NextCursor
		d.mu.Unlock()
		if !out.HasMore {
			return
		}
	}
}

type account struct {
	username string
	id       string
	prefix   int // first group of the ids of this account's notes (distinct per account)
	devs     []*device
	written  map[string]time.Time // "id@version" -> when the write was sent
}

func TestFiveDevicesOfOneAccountConverge(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t)
	sessions, key := newSessions(t, pool)
	tokens, alive := accessFor(t, key, sessions)
	handler, err := auth.NewBossHandler(auth.NewPGAccounts(pool), sessions, 4)
	if err != nil {
		t.Fatal(err)
	}
	router := httpapi.NewRouter(httpapi.Deps{
		DB: pool, Tokens: tokens, Sessions: alive, Logger: logx.New(io.Discard, slog.LevelError), ServerVersion: "test",
		Auth:  &httpapi.AuthDeps{Accounts: auth.NewPGAccounts(pool), Store: sessions, Throttle: auth.NewThrottle(time.Now), Boss: handler},
		Notes: notes.New(pool, permission.New()),
	})
	hash, _ := bcrypt.GenerateFromPassword([]byte(password), 4)

	// Account "me" has five devices; a second account "other" works at the same time with two,
	// so the feed has to keep the two apart while sharing one global sequence.
	accounts := []*account{{username: "me", prefix: 1, written: map[string]time.Time{}}, {username: "other", prefix: 2, written: map[string]time.Time{}}}
	var all []*device
	for ai, acc := range accounts {
		if err := pool.QueryRow(ctx, `INSERT INTO users (email, username, password_hash) VALUES ($1, $2, $3) RETURNING id::text`,
			acc.username+"@example.test", acc.username, string(hash)).Scan(&acc.id); err != nil {
			t.Fatal(err)
		}
		n := devices
		if ai == 1 {
			n = 2
		}
		for i := 0; i < n; i++ {
			c := apitest.New(t, router.Handler())
			c.RemoteAddr = fmt.Sprintf("198.51.100.%d:5000", ai*10+i+1)
			resp := c.Do("POST", "/v1/auth/login", map[string]string{"email": acc.username + "@example.test", "password": password}, "X-Client-Platform", "android")
			var out struct {
				AccessToken string `json:"access_token"`
			}
			resp.JSON(t, &out)
			c.Headers["Authorization"] = "Bearer " + out.AccessToken
			d := &device{name: fmt.Sprintf("%s-device-%d", acc.username, i+1), account: acc.username, client: c, view: map[string]int64{}, seen: map[string]time.Time{}}
			acc.devs = append(acc.devs, d)
			all = append(all, d)
		}
	}

	var wmu sync.Mutex
	var writeTimes []time.Duration // how long each write request took (send to answer)
	// record is called right after the write's answer arrived.
	record := func(acc *account, id string, version int64, sentAt time.Time) {
		wmu.Lock()
		acc.written[fmt.Sprintf("%s@%d", id, version)] = sentAt
		writeTimes = append(writeTimes, time.Since(sentAt))
		wmu.Unlock()
	}
	noteID := func(acc *account, dev, n int) string {
		return fmt.Sprintf("%02x%06x-0000-4000-8000-%012x", acc.prefix, dev, n)
	}

	stop := make(chan struct{})
	var pollers sync.WaitGroup
	for _, d := range all {
		pollers.Add(1)
		go func() {
			defer pollers.Done()
			tick := time.NewTicker(pollEvery)
			defer tick.Stop()
			for {
				select {
				case <-stop:
					return
				case <-tick.C:
					d.poll(t)
				}
			}
		}()
	}

	var writers sync.WaitGroup
	for ai, acc := range accounts {
		for i, d := range acc.devs {
			writers.Add(1)
			go func() {
				defer writers.Done()
				rng := rand.New(rand.NewSource(int64(ai*100 + i + 1)))
				var mine []string
				for n := 0; n < notesPerDev; n++ {
					time.Sleep(time.Duration(rng.Intn(120)) * time.Millisecond)
					id := noteID(acc, i+1, n+1)
					sent := time.Now()
					resp := d.client.Do("POST", "/v1/notes", map[string]any{"id": id, "title": fmt.Sprintf("%s note %d", d.name, n)}, "Idempotency-Key", "c-"+id)
					if resp.Status != http.StatusCreated {
						t.Errorf("%s create: %d %s", d.name, resp.Status, resp.Body)
						return
					}
					record(acc, id, 1, sent)
					mine = append(mine, id)
				}
				// Edit notes other devices of the same account made too, from this device's own
				// (possibly stale) view.
				for e := 0; e < notesPerDev*editsPerNote; e++ {
					time.Sleep(time.Duration(rng.Intn(120)) * time.Millisecond)
					target := noteID(acc, rng.Intn(len(acc.devs))+1, rng.Intn(notesPerDev)+1)
					d.mu.Lock()
					base, known := d.view[target]
					d.mu.Unlock()
					if !known {
						target = mine[rng.Intn(len(mine))]
						d.mu.Lock()
						base = d.view[target]
						d.mu.Unlock()
					}
					sent := time.Now()
					resp := d.client.Do("PATCH", "/v1/notes/"+target, map[string]any{"base_version": base, "title": fmt.Sprintf("%s edit %d", d.name, e)})
					if resp.Status != 200 {
						t.Errorf("%s patch: %d %s", d.name, resp.Status, resp.Body)
						return
					}
					var out struct {
						Note struct {
							Version int64 `json:"version"`
						} `json:"note"`
					}
					_ = json.Unmarshal(resp.Body, &out)
					record(acc, target, out.Note.Version, sent)
				}
			}()
		}
	}
	writers.Wait()

	// Each account's newest sequence number.
	heads := map[string]int64{}
	for _, acc := range accounts {
		var head int64
		if err := pool.QueryRow(ctx, `SELECT max(seq) FROM change_log WHERE audience_user_id = $1::uuid`, acc.id).Scan(&head); err != nil {
			t.Fatal(err)
		}
		heads[acc.username] = head
	}
	// Let every device catch up (the wait is bounded by two poll intervals plus a margin).
	deadline := time.Now().Add(2*pollEvery + 10*time.Second)
	caughtUp := false
	for time.Now().Before(deadline) && !caughtUp {
		caughtUp = true
		for _, d := range all {
			d.mu.Lock()
			if d.cursor < heads[d.account] {
				caughtUp = false
			}
			d.mu.Unlock()
		}
		time.Sleep(50 * time.Millisecond)
	}
	if !caughtUp {
		t.Error("some device did not catch up with the server before the deadline")
	}
	close(stop)
	pollers.Wait()

	var lat []time.Duration
	clamped := 0
	for _, acc := range accounts {
		// The truth is in the database.
		truth := map[string]int64{}
		rows, err := pool.Query(ctx, `SELECT id::text, version FROM notes WHERE owner_id = $1::uuid`, acc.id)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var id string
			var v int64
			_ = rows.Scan(&id, &v)
			truth[id] = v
		}
		rows.Close()
		wantNotes := len(acc.devs) * notesPerDev
		if len(truth) != wantNotes {
			t.Fatalf("%s: expected %d notes, found %d", acc.username, wantNotes, len(truth))
		}
		var total int64
		for _, v := range truth {
			total += v
		}
		if want := int64(wantNotes * (1 + editsPerNote)); total != want {
			t.Errorf("%s: lost or duplicated writes: versions add up to %d, want %d", acc.username, total, want)
		}

		// The log rows of this account, exactly as the database holds them.
		logSeqs := map[int64]bool{}
		srows, err := pool.Query(ctx, `SELECT seq FROM change_log WHERE audience_user_id = $1::uuid`, acc.id)
		if err != nil {
			t.Fatal(err)
		}
		for srows.Next() {
			var s int64
			_ = srows.Scan(&s)
			logSeqs[s] = true
		}
		srows.Close()
		if len(logSeqs) != len(acc.written) {
			t.Errorf("%s: change log has %d rows for %d writes: a number was skipped or a write is missing", acc.username, len(logSeqs), len(acc.written))
		}

		for _, d := range acc.devs {
			if len(d.view) != len(truth) {
				t.Errorf("%s sees %d notes, want %d", d.name, len(d.view), len(truth))
			}
			for id, v := range truth {
				if d.view[id] != v {
					t.Errorf("%s: note %s at version %d, server has %d", d.name, id, d.view[id], v)
				}
			}
			// The device received exactly this account's rows: strictly increasing, no repeats,
			// none from another account (gaps are the other account's rows).
			if len(d.seqs) != len(logSeqs) {
				t.Errorf("%s received %d rows, the log has %d", d.name, len(d.seqs), len(logSeqs))
			}
			for k, s := range d.seqs {
				if k > 0 && s <= d.seqs[k-1] {
					t.Errorf("%s: sequence not strictly increasing at %d: %v then %v", d.name, k, d.seqs[k-1], s)
					break
				}
				if !logSeqs[s] {
					t.Errorf("%s received sequence %d, which is not a row of its account", d.name, s)
					break
				}
			}
		}

		// Time from sending a write to the poll that first returned its row, on every device.
		for key, sentAt := range acc.written {
			for _, d := range acc.devs {
				seenAt, ok := d.seen[key]
				if !ok {
					t.Errorf("%s never saw %s", d.name, key)
					continue
				}
				l := seenAt.Sub(sentAt)
				if l < 0 {
					l = 0 // a poll returned the row before the writer's answer arrived
					clamped++
				}
				lat = append(lat, l)
			}
		}
	}

	// An account cannot touch the other account's notes.
	other := accounts[1].devs[0]
	if r := other.client.Do("PATCH", "/v1/notes/"+noteID(accounts[0], 1, 1), map[string]any{"base_version": 1, "title": "hijack"}); r.Status != 404 {
		t.Errorf("another account's patch answered %d, want 404", r.Status)
	}

	if len(lat) == 0 {
		t.Fatal("no observations")
	}
	pct := func(xs []time.Duration, q float64) time.Duration {
		return xs[int(float64(len(xs)-1)*q)].Round(time.Millisecond)
	}
	sort.Slice(lat, func(i, j int) bool { return lat[i] < lat[j] })
	sort.Slice(writeTimes, func(i, j int) bool { return writeTimes[i] < writeTimes[j] })
	// visible: from sending a write to the poll that first returned it (what a user waits for);
	// write: how long the write request itself took, which is part of "visible".
	summary := fmt.Sprintf("accounts=2 devices=%d+2 writes=%d+%d observations=%d poll=%v visible p50=%v p95=%v max=%v write p50=%v p95=%v max=%v clamped=%d",
		devices, len(accounts[0].written), len(accounts[1].written), len(lat), pollEvery,
		pct(lat, 0.5), pct(lat, 0.95), pct(lat, 1), pct(writeTimes, 0.5), pct(writeTimes, 0.95), pct(writeTimes, 1), clamped)
	t.Log(summary)
	if lat[len(lat)-1] > 5*time.Second {
		t.Errorf("a change took %v to reach a polling device (requirement: 5 s): %s", lat[len(lat)-1], summary)
	}
	if out := os.Getenv("MEASURE_OUT"); out != "" {
		_ = os.WriteFile(out, []byte(summary+"\n"), 0o600)
	}
}
