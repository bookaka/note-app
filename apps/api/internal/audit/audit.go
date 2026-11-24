// Package audit writes a small append-only record of security-relevant events as JSON lines on an
// output stream (stdout in the server). Lines carry ids, never emails, passwords, tokens or note
// text; fields with sensitive names are dropped. `api admin replay-audit` reads these lines back after
// a restore (see internal/admin/replay.go), so every field it needs must be listed in allowed.
package audit

import (
	"encoding/json"
	"io"
	"sort"
	"strings"
	"sync"
	"time"
)

// Logger writes audit lines. A nil Logger is safe and writes nothing.
type Logger struct {
	mu  sync.Mutex
	w   io.Writer
	now func() time.Time
}

// New returns a Logger writing to w.
func New(w io.Writer) *Logger { return &Logger{w: w, now: time.Now} }

// allowed field names. Everything else is dropped, so a careless caller cannot write secrets.
var allowed = map[string]bool{
	"user_id": true, "note_id": true, "session_id": true, "actor": true, "count": true,
	"reason": true, "recovered_note_id": true, "note_ids": true, "folder_id": true, "folder_ids": true,
	"team_id": true, "invitation_id": true, "role": true, "target_user_id": true, "limit": true,
}

// Event writes one line: {"time", "event":"audit", "audit_event":name, ...allowed fields}.
func (l *Logger) Event(name string, fields map[string]string) {
	if l == nil || l.w == nil {
		return
	}
	rec := map[string]string{
		"time":        l.now().UTC().Format(time.RFC3339),
		"event":       "audit",
		"audit_event": name,
	}
	keys := make([]string, 0, len(fields))
	for k := range fields {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if lower := strings.ToLower(k); allowed[lower] {
			rec[lower] = fields[k] // stored in lower case, so it can never shadow time/event/audit_event
		}
	}
	line, err := json.Marshal(rec)
	if err != nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	_, _ = l.w.Write(append(line, '\n'))
}
