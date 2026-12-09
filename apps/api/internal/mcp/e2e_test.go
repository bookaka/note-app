package mcp

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"note/api/internal/audit"
	"note/api/internal/auth"
	"note/api/internal/oauth"
)

type oneAccount struct{ u *auth.User }

func (o oneAccount) FindByEmail(context.Context, string) (*auth.User, error) { return o.u, nil }
func (o oneAccount) FindByID(context.Context, string) (*auth.User, error)    { return o.u, nil }

// TestAgentJourney is what a real agent does, end to end through HTTP: it finds the sign-in server
// from the 401, registers, sends the person through consent, trades the code for tokens, calls tools,
// refreshes, and is cut off when the person disconnects it.
func TestAgentJourney(t *testing.T) {
	const base = "https://notes.example.test"
	hash, _ := auth.HashPassword("correct horse battery")
	user := &auth.User{ID: "11111111-1111-1111-1111-111111111111", Email: "an@example.test", PasswordHash: hash}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	now := time.Now()
	srv, err := oauth.New(oauth.Config{BaseURL: base, Resource: base + "/mcp", Secret: []byte(strings.Repeat("s", 32))},
		oauth.NewMemStore(), oneAccount{user}, auth.NewThrottle(time.Now), audit.New(io.Discard), log, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	backend := &fakeBackend{}
	mux := http.NewServeMux()
	mux.Handle("/mcp", New(Config{BaseURL: base, Version: "t"}, srv, backend, audit.New(io.Discard), log, func() time.Time { return now }))
	mux.Handle("/oauth/", srv.Handler())
	mux.Handle("/.well-known/", srv.Handler())

	send := func(method, path string, body io.Reader, hdr ...string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, body)
		r.RemoteAddr = "203.0.113.4:5"
		for i := 0; i+1 < len(hdr); i += 2 {
			r.Header.Set(hdr[i], hdr[i+1])
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	form := func(path string, v url.Values) *httptest.ResponseRecorder {
		return send("POST", path, strings.NewReader(v.Encode()), "Content-Type", "application/x-www-form-urlencoded")
	}

	// 1. no token: the 401 names the metadata, which names the sign-in server
	w := send("POST", "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize"}`), "Content-Type", "application/json")
	if w.Code != 401 || !strings.Contains(w.Header().Get("WWW-Authenticate"), "/.well-known/oauth-protected-resource") {
		t.Fatalf("first call: %d %q", w.Code, w.Header().Get("WWW-Authenticate"))
	}
	var meta struct {
		Resource string   `json:"resource"`
		Servers  []string `json:"authorization_servers"`
	}
	_ = json.Unmarshal(send("GET", "/.well-known/oauth-protected-resource", nil).Body.Bytes(), &meta)
	if meta.Resource != base+"/mcp" || len(meta.Servers) != 1 || meta.Servers[0] != base {
		t.Fatalf("resource metadata: %+v", meta)
	}
	var as struct {
		Registration string `json:"registration_endpoint"`
		Token        string `json:"token_endpoint"`
	}
	_ = json.Unmarshal(send("GET", "/.well-known/oauth-authorization-server", nil).Body.Bytes(), &as)
	if as.Registration != base+"/oauth/register" || as.Token != base+"/oauth/token" {
		t.Fatalf("server metadata: %+v", as)
	}

	// 2. register, authorize, sign in, agree, get tokens
	reg := send("POST", "/oauth/register", strings.NewReader(`{"client_name":"Claude","redirect_uris":["https://claude.example.test/cb"]}`))
	var client struct {
		ID string `json:"client_id"`
	}
	_ = json.Unmarshal(reg.Body.Bytes(), &client)
	verifier := strings.Repeat("v", 60)
	sum := sha256.Sum256([]byte(verifier))
	q := url.Values{"response_type": {"code"}, "client_id": {client.ID}, "redirect_uri": {"https://claude.example.test/cb"}, "state": {"s"},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])}, "code_challenge_method": {"S256"}, "resource": {base + "/mcp"}, "scope": {"notes:read notes:write"}}
	page := send("GET", "/oauth/authorize?"+q.Encode(), nil).Body.String()
	field := func(body string) string {
		i := strings.Index(body, `name="request" value="`) + len(`name="request" value="`)
		return body[i : i+strings.Index(body[i:], `"`)]
	}
	req := field(page)
	if w := form("/oauth/authorize/login", url.Values{"request": {req}, "email": {"an@example.test"}, "password": {"correct horse battery"}}); w.Code != 200 {
		t.Fatalf("login: %d", w.Code)
	}
	w = form("/oauth/authorize/consent", url.Values{"request": {req}, "decision": {"allow"}, "scope": {"notes:read", "notes:write"}})
	loc, _ := url.Parse(w.Header().Get("Location"))
	w = form("/oauth/token", url.Values{"grant_type": {"authorization_code"}, "code": {loc.Query().Get("code")}, "client_id": {client.ID},
		"redirect_uri": {"https://claude.example.test/cb"}, "code_verifier": {verifier}, "resource": {base + "/mcp"}})
	var tok struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &tok) != nil || tok.Access == "" {
		t.Fatalf("token: %d %s", w.Code, w.Body)
	}

	// 3. use the tools
	call := func(token, body string) *httptest.ResponseRecorder {
		return send("POST", "/mcp", strings.NewReader(body), "Content-Type", "application/json", "Authorization", "Bearer "+token)
	}
	if w := call(tok.Access, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`); w.Code != 200 || !strings.Contains(w.Body.String(), "append_to_note") || strings.Contains(w.Body.String(), "create_task") {
		t.Fatalf("tools/list: %d %s", w.Code, w.Body)
	}
	if w := call(tok.Access, `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"read_note","arguments":{"id":"n1"}}}`); !strings.Contains(w.Body.String(), "- [ ] a") {
		t.Fatalf("read_note: %s", w.Body)
	}
	if w := call(tok.Access, `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"create_task","arguments":{"title":"x"}}}`); !strings.Contains(w.Body.String(), "did not allow") {
		t.Fatalf("a tool outside the grant: %s", w.Body)
	}

	// 4. refresh, then disconnect: everything stops
	w = form("/oauth/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {tok.Refresh}, "client_id": {client.ID}})
	var next struct {
		Access string `json:"access_token"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &next) != nil || next.Access == "" {
		t.Fatalf("refresh: %d %s", w.Code, w.Body)
	}
	p, err := srv.Verify(context.Background(), next.Access)
	if err != nil {
		t.Fatal(err)
	}
	if err := srv.Revoke(context.Background(), p.UserID, p.GrantID); err != nil {
		t.Fatal(err)
	}
	if w := call(next.Access, `{"jsonrpc":"2.0","id":4,"method":"ping"}`); w.Code != 401 {
		t.Fatalf("after disconnect: %d", w.Code)
	}
	if w := form("/oauth/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {tok.Refresh}}); w.Code != 400 {
		t.Fatalf("refresh after disconnect: %d", w.Code)
	}
}
