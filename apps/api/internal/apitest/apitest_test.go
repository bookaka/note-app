package apitest

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

// recorder captures failures instead of failing the test, so we can check that the client
// notices a response that breaks the contract.
type recorder struct {
	testing.TB
	errs []string
}

func (r *recorder) Helper() {}
func (r *recorder) Errorf(format string, args ...any) {
	r.errs = append(r.errs, fmt.Sprintf(format, args...))
}

func handlerReturning(status int, body string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	})
}

func TestTheClientAcceptsAConformingResponse(t *testing.T) {
	rec := &recorder{TB: t}
	New(rec, handlerReturning(200, `{"status":"ready"}`)).Do("GET", "/health", nil)
	if len(rec.errs) != 0 {
		t.Fatalf("a conforming response was rejected: %v", rec.errs)
	}
}

func TestTheClientCatchesResponsesThatBreakTheContract(t *testing.T) {
	cases := map[string]struct {
		path   string
		status int
		body   string
	}{
		"value outside the enum":  {"/health", 200, `{"status":"weird"}`},
		"missing required field":  {"/version", 200, `{}`},
		"extra field leaks":       {"/version", 200, `{"server_version":"1","password_hash":"x"}`},
		"wrong type":              {"/version", 200, `{"server_version":1}`},
		"undocumented status":     {"/version", 418, `{"server_version":"1"}`},
		"error without its shape": {"/version", 500, `{"oops":true}`},
		"error code not in enum":  {"/version", 500, `{"error":{"code":"made_up","message":"m","request_id":"r"}}`},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			rec := &recorder{TB: t}
			New(rec, handlerReturning(tc.status, tc.body)).Do("GET", tc.path, nil)
			if len(rec.errs) == 0 {
				t.Errorf("the client accepted a response that breaks the contract: %d %s", tc.status, tc.body)
			}
		})
	}
}

func TestTheClientRejectsABadIDFormat(t *testing.T) {
	rec := &recorder{TB: t}
	body := `{"note":{"id":"not-a-uuid","title":"t","folder":"","tags":[],"version":1,"created_at":"2026-11-04T00:00:00Z","updated_at":"2026-11-04T00:00:00Z"},"superseded":false}`
	New(rec, handlerReturning(200, body)).Do("PATCH", "/v1/notes/3f2b1c1e-0d7a-4c63-9d57-0f6b2f1a9e11", nil)
	joined := strings.Join(rec.errs, "\n")
	if len(rec.errs) == 0 || !strings.Contains(joined, "id") {
		t.Errorf("a response with a malformed uuid must be flagged, got %v", rec.errs)
	}
}

func TestTheClientFlagsARouteThatIsNotInTheContract(t *testing.T) {
	rec := &recorder{TB: t}
	New(rec, handlerReturning(200, `{}`)).Do("GET", "/nope", nil)
	if len(rec.errs) == 0 {
		t.Error("an undocumented route must be flagged")
	}
}
