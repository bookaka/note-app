// Package logx builds the structured logger. It never prints secrets or note content: attributes
// with sensitive names (or inside a group with a sensitive name) are replaced, and values wrapped
// in Secret print as redacted.
//
// Limits, by design: redaction applies to attribute keys and group names. It does not inspect the
// message text, error values (a driver error can embed a connection string) or the contents of
// maps and structs passed as one value. Callers log fixed messages and plain attributes, and
// convert errors to an error class before logging.
package logx

import (
	"io"
	"log/slog"
	"strings"
)

const redacted = "[redacted]"

// deniedExact are attribute names (compared in lower case) that are always redacted.
var deniedExact = map[string]bool{
	"password": true, "passwd": true, "pwd": true, "token": true, "authorization": true,
	"cookie": true, "set-cookie": true, "code": true, "code_verifier": true, "code_challenge": true,
	"state": true, "nonce": true, "secret": true, "query": true, "raw_query": true, "body": true,
	"title": true, "content": true, "text": true, "folder": true, "tags": true, "update": true,
	"data": true, "email": true, "username": true, "identifier": true, "dsn": true,
	"database_url": true, "refresh": true, "otp": true, "pin": true,
}

// deniedFragments redact any name that contains one of them.
var deniedFragments = []string{
	"password", "passphrase", "token", "secret", "authorization", "cookie", "apikey", "api_key",
	"api-key", "session", "bearer", "credential", "jwt", "private",
}

func isDenied(key string) bool {
	k := strings.ToLower(key)
	if deniedExact[k] {
		return true
	}
	for _, fragment := range deniedFragments {
		if strings.Contains(k, fragment) {
			return true
		}
	}
	return false
}

// Secret is a string that always prints as redacted: in slog, fmt (%v, %s, %#v) and JSON.
type Secret string

// LogValue implements slog.LogValuer.
func (Secret) LogValue() slog.Value { return slog.StringValue(redacted) }

// String keeps fmt from printing the value.
func (Secret) String() string { return redacted }

// GoString keeps %#v from printing the value.
func (Secret) GoString() string { return `"` + redacted + `"` }

// MarshalText keeps encoding/json and other encoders from printing the value.
func (Secret) MarshalText() ([]byte, error) { return []byte(redacted), nil }

// New returns a JSON logger that writes to w at the given level and redacts sensitive attributes.
func New(w io.Writer, level slog.Level) *slog.Logger {
	handler := slog.NewJSONHandler(w, &slog.HandlerOptions{
		Level: level,
		ReplaceAttr: func(groups []string, a slog.Attr) slog.Attr {
			if a.Value.Kind() == slog.KindGroup {
				return a
			}
			for _, group := range groups {
				if isDenied(group) {
					return slog.String(a.Key, redacted)
				}
			}
			if isDenied(a.Key) {
				return slog.String(a.Key, redacted)
			}
			return a
		},
	})
	return slog.New(handler)
}
