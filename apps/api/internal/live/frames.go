package live

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
)

// Close codes (see api/live-protocol.md).
const (
	CodeGoingAway      = 1001
	CodeInternal       = 1011
	CodeAuthFailed     = 4001
	CodeSessionEnded   = 4002
	CodeInvalidFrame   = 4005
	CodeLimit          = 4006
	CodeUpgradeRequire = 4426
)

// Rejection reasons of a "rejected" frame.
const (
	ReasonDeleted  = "deleted"
	ReasonPurged   = "purged"
	ReasonTooLarge = "too_large"
	ReasonInvalid  = "invalid"
)

// inFrame is any frame a client may send. Unknown fields are ignored (a newer client may add some).
type inFrame struct {
	T             string `json:"t"`
	Token         string `json:"token"`
	ClientVersion string `json:"client_version"`
	Note          string `json:"note"`
	SV            string `json:"sv"`
	Data          string `json:"data"`
	Ref           string `json:"ref"`
}

var errBadFrame = errors.New("live: invalid frame")

// maxCursorLen caps a cursor frame's data (P11): two Yjs relative positions as JSON are ~150 bytes.
const maxCursorLen = 512

// maxTokenLen caps the auth frame's token: an access token (JWT) is about 300 characters, and the
// HTTP API takes at most 1024 too.
const maxTokenLen = 1024

var noteShape = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// parsed is a checked client frame.
type parsed struct {
	t             string
	token         string
	clientVersion string
	note          string
	sv            []byte
	data          []byte
	ref           string
}

// parseFrame checks a client frame's shape. Errors never carry frame content.
func parseFrame(raw []byte) (parsed, error) {
	var f inFrame
	if err := json.Unmarshal(raw, &f); err != nil {
		return parsed{}, errBadFrame
	}
	p := parsed{t: f.T}
	switch f.T {
	case "auth":
		if f.Token == "" || len(f.Token) > maxTokenLen || len(f.ClientVersion) > 32 {
			return parsed{}, errBadFrame
		}
		p.token, p.clientVersion = f.Token, f.ClientVersion
	case "open", "update", "close_note", "cursor":
		note := strings.ToLower(f.Note)
		if !noteShape.MatchString(note) {
			return parsed{}, errBadFrame
		}
		p.note = note
		if f.T == "open" && f.SV != "" {
			sv, err := base64.StdEncoding.DecodeString(f.SV)
			if err != nil {
				return parsed{}, errBadFrame
			}
			p.sv = sv
		}
		if f.T == "update" {
			data, err := base64.StdEncoding.DecodeString(f.Data)
			if err != nil || len(data) == 0 {
				return parsed{}, errBadFrame
			}
			if len(f.Ref) > 256 {
				return parsed{}, errBadFrame
			}
			p.data, p.ref = data, f.Ref
		}
		if f.T == "cursor" {
			// Opaque to the server; empty clears the sender's cursor.
			data, err := base64.StdEncoding.DecodeString(f.Data)
			if err != nil || len(data) > maxCursorLen {
				return parsed{}, errBadFrame
			}
			p.data = data
		}
	case "ping":
	default:
		return parsed{}, errBadFrame
	}
	return p, nil
}

func b64(b []byte) string { return base64.StdEncoding.EncodeToString(b) }

func mustJSON(v any) []byte {
	out, err := json.Marshal(v)
	if err != nil {
		panic("live: cannot encode a server frame: " + err.Error()) // only fixed shapes are encoded
	}
	return out
}

func syncFrame(note string, data []byte, head int64) []byte {
	return mustJSON(struct {
		T    string `json:"t"`
		Note string `json:"note"`
		Data string `json:"data"`
		Head int64  `json:"head"`
	}{"sync", note, b64(data), head})
}

func ackFrame(ref string, head int64) []byte {
	return mustJSON(struct {
		T    string `json:"t"`
		Ref  string `json:"ref"`
		Head int64  `json:"head"`
	}{"ack", ref, head})
}

func updateFrame(note string, data []byte) []byte {
	return mustJSON(struct {
		T    string `json:"t"`
		Note string `json:"note"`
		Data string `json:"data"`
	}{"update", note, b64(data)})
}

// PresentUser is one person with the note open (P5 presence).
type PresentUser struct {
	UserID string `json:"user_id"`
	Email  string `json:"email"`
}

func presenceFrame(note string, users []PresentUser) []byte {
	return mustJSON(struct {
		T     string        `json:"t"`
		Note  string        `json:"note"`
		Users []PresentUser `json:"users"`
	}{"presence", note, users})
}

// cursorFrame is another device's cursor in a note both have open (P11). from tells devices of
// one person apart; data is the client's own encoding (empty: the cursor is gone).
func cursorFrame(note, from string, user PresentUser, data []byte) []byte {
	return mustJSON(struct {
		T      string `json:"t"`
		Note   string `json:"note"`
		From   string `json:"from"`
		UserID string `json:"user_id"`
		Email  string `json:"email"`
		Data   string `json:"data"`
	}{"cursor", note, from, user.UserID, user.Email, b64(data)})
}

func deniedFrame(note string) []byte {
	return mustJSON(struct {
		T    string `json:"t"`
		Note string `json:"note"`
	}{"denied", note})
}

func rejectedFrame(note, ref, reason, recovered string) []byte {
	return mustJSON(struct {
		T         string `json:"t"`
		Note      string `json:"note"`
		Ref       string `json:"ref"`
		Reason    string `json:"reason"`
		Recovered string `json:"recovered_note_id,omitempty"`
	}{"rejected", note, ref, reason, recovered})
}

var pongFrame = []byte(`{"t":"pong"}`)
