package oauth

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"note/api/internal/audit"
	"note/api/internal/auth"
)

// Config sets the server up.
type Config struct {
	// BaseURL is how agents reach this server, with no trailing slash: the issuer of the tokens.
	BaseURL string
	// Resource is the MCP endpoint, the audience of the access tokens (BaseURL + "/mcp").
	Resource string
	// Secret is the server's signing secret; the agents' access key is derived from it.
	Secret []byte
	// TrustedProxies are the addresses (IPs or CIDR ranges) of reverse proxies whose X-Forwarded-For
	// header may be believed, to tell people apart for rate limits. Empty: the connecting address.
	TrustedProxies []string
	// Providers are the other ways to sign in on the consent page (Google). Optional.
	Providers []Provider
}

// Server is the authorization server. Its Handler serves /.well-known/*, /oauth/*.
type Server struct {
	cfg       Config
	store     Store
	accounts  auth.Accounts
	throttle  *auth.Throttle
	register  *auth.Limiter
	audit     *audit.Logger
	log       *slog.Logger
	now       func() time.Time
	accessKey []byte
	id        *idSigner
	grants    *grantCache
	proxies   []*net.IPNet
	providers []Provider
}

// New returns the server.
func New(cfg Config, store Store, accounts auth.Accounts, throttle *auth.Throttle, a *audit.Logger, log *slog.Logger, now func() time.Time) (*Server, error) {
	if now == nil {
		now = time.Now
	}
	if len(cfg.Secret) < 32 || cfg.BaseURL == "" || cfg.Resource == "" {
		return nil, fmt.Errorf("oauth: a base URL, a resource and a 32-byte secret are required")
	}
	cfg.BaseURL = strings.TrimRight(cfg.BaseURL, "/")
	signer, err := newIDSigner()
	if err != nil {
		return nil, err
	}
	s := &Server{
		cfg: cfg, store: store, accounts: accounts, throttle: throttle, audit: a, log: log, now: now,
		register:  auth.NewLimiter(now, 20, time.Hour),
		accessKey: derive(cfg.Secret, "note-agent-access-v1"), id: signer,
	}
	s.providers = cfg.Providers
	for _, entry := range cfg.TrustedProxies {
		if ip := net.ParseIP(entry); ip != nil {
			bits := 8 * len(ip.To16())
			if ip.To4() != nil {
				ip, bits = ip.To4(), 32
			}
			s.proxies = append(s.proxies, &net.IPNet{IP: ip, Mask: net.CIDRMask(bits, bits)})
		} else if _, n, err := net.ParseCIDR(entry); err == nil {
			s.proxies = append(s.proxies, n)
		} else {
			return nil, fmt.Errorf("oauth: trusted proxy %q is not an IP address or a CIDR range", entry)
		}
	}
	s.grants = &grantCache{store: store, ttl: 5 * time.Second, seen: map[string]cached{}}
	return s, nil
}

// grantCache remembers for a few seconds that a grant was alive, so each MCP call does not query
// the database. A revoked grant stops working within that time on this server; Forget ends it now.
type grantCache struct {
	store Store
	ttl   time.Duration
	mu    sync.Mutex
	seen  map[string]cached
}

type cached struct {
	until time.Time
}

func (c *grantCache) alive(ctx context.Context, id string, now time.Time) (Grant, error) {
	c.mu.Lock()
	if e, ok := c.seen[id]; ok && now.Before(e.until) {
		c.mu.Unlock()
		return Grant{ID: id}, nil
	}
	c.mu.Unlock()
	g, err := c.store.Grant(ctx, id, now)
	if err != nil {
		return Grant{}, err
	}
	c.mu.Lock()
	if len(c.seen) > 4096 {
		c.seen = map[string]cached{}
	}
	c.seen[id] = cached{until: now.Add(c.ttl)}
	c.mu.Unlock()
	return g, nil
}

// Forget makes this server check the grant again at once (after a revoke).
func (s *Server) Forget(id string) {
	s.grants.mu.Lock()
	delete(s.grants.seen, id)
	s.grants.mu.Unlock()
}

// Handler serves the protocol endpoints.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /.well-known/oauth-protected-resource", s.protectedResource)
	mux.HandleFunc("GET /.well-known/oauth-protected-resource/mcp", s.protectedResource)
	mux.HandleFunc("GET /.well-known/oauth-authorization-server", s.metadata)
	mux.HandleFunc("GET /.well-known/openid-configuration", s.metadata)
	mux.HandleFunc("GET /oauth/jwks.json", s.jwks)
	mux.HandleFunc("POST /oauth/register", s.registerClient)
	mux.HandleFunc("GET /oauth/authorize", s.authorize)
	mux.HandleFunc("POST /oauth/authorize/login", s.login)
	mux.HandleFunc("POST /oauth/authorize/consent", s.consent)
	mux.HandleFunc("POST /oauth/authorize/{provider}", s.providerStart)
	mux.HandleFunc("GET /oauth/authorize/{provider}/callback", s.providerCallback)
	mux.HandleFunc("POST /oauth/token", s.token)
	mux.HandleFunc("POST /oauth/revoke", s.revoke)
	mux.HandleFunc("GET /oauth/userinfo", s.userinfo)
	mux.HandleFunc("POST /oauth/userinfo", s.userinfo)
	return noStore(mux)
}

func noStore(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// oauthError answers in the RFC 6749 shape.
func oauthError(w http.ResponseWriter, status int, code, description string) {
	writeJSON(w, status, map[string]string{"error": code, "error_description": description})
}

func (s *Server) protectedResource(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"resource":                 s.cfg.Resource,
		"authorization_servers":    []string{s.cfg.BaseURL},
		"scopes_supported":         AllScopes,
		"bearer_methods_supported": []string{"header"},
		"resource_name":            "Notes",
	})
}

func (s *Server) metadata(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"issuer":                                         s.cfg.BaseURL,
		"authorization_endpoint":                         s.cfg.BaseURL + "/oauth/authorize",
		"token_endpoint":                                 s.cfg.BaseURL + "/oauth/token",
		"registration_endpoint":                          s.cfg.BaseURL + "/oauth/register",
		"revocation_endpoint":                            s.cfg.BaseURL + "/oauth/revoke",
		"userinfo_endpoint":                              s.cfg.BaseURL + "/oauth/userinfo",
		"jwks_uri":                                       s.cfg.BaseURL + "/oauth/jwks.json",
		"scopes_supported":                               AllScopes,
		"response_types_supported":                       []string{"code"},
		"response_modes_supported":                       []string{"query"},
		"grant_types_supported":                          []string{"authorization_code", "refresh_token"},
		"code_challenge_methods_supported":               []string{"S256"},
		"token_endpoint_auth_methods_supported":          []string{"none"},
		"subject_types_supported":                        []string{"public"},
		"id_token_signing_alg_values_supported":          []string{"ES256"},
		"claims_supported":                               []string{"sub", "iss", "aud", "exp", "iat", "nonce", "email"},
		"authorization_response_iss_parameter_supported": true,
	})
}

func (s *Server) jwks(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"keys": []map[string]string{s.id.jwk()}})
}

// ---- registration (RFC 7591) -------------------------------------------------------------------

type registration struct {
	ClientName              string   `json:"client_name"`
	RedirectURIs            []string `json:"redirect_uris"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"`
	GrantTypes              []string `json:"grant_types"`
	ResponseTypes           []string `json:"response_types"`
}

func (s *Server) registerClient(w http.ResponseWriter, r *http.Request) {
	if wait := s.register.Allow(s.clientIP(r)); wait > 0 {
		oauthError(w, http.StatusTooManyRequests, "temporarily_unavailable", "Too many registrations; try again later.")
		return
	}
	var in registration
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&in); err != nil {
		oauthError(w, http.StatusBadRequest, "invalid_client_metadata", "The body must be JSON.")
		return
	}
	if m := in.TokenEndpointAuthMethod; m != "" && m != "none" {
		oauthError(w, http.StatusBadRequest, "invalid_client_metadata", "Only public clients (token_endpoint_auth_method none) are supported.")
		return
	}
	name := cleanName(in.ClientName)
	if name == "" || len(in.RedirectURIs) == 0 || len(in.RedirectURIs) > 10 {
		oauthError(w, http.StatusBadRequest, "invalid_client_metadata", "client_name and 1 to 10 redirect_uris are required.")
		return
	}
	for _, u := range in.RedirectURIs {
		if !validRedirectURI(u) {
			oauthError(w, http.StatusBadRequest, "invalid_redirect_uri", "A redirect URI is not allowed.")
			return
		}
	}
	id, _ := newSecret()
	id = id[:32]
	c := Client{ID: id, Name: name, RedirectURIs: in.RedirectURIs}
	if err := s.store.CreateClient(r.Context(), c); err != nil {
		s.fail(w, "register", err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"client_id": c.ID, "client_id_issued_at": s.now().Unix(), "client_name": c.Name,
		"redirect_uris": c.RedirectURIs, "token_endpoint_auth_method": "none",
		"grant_types": []string{"authorization_code", "refresh_token"}, "response_types": []string{"code"},
	})
}

// cleanName keeps a client name to printable text of at most 100 characters.
func cleanName(s string) string {
	var b strings.Builder
	n := 0
	for _, r := range strings.TrimSpace(s) {
		if r < 0x20 || r == 0x7f {
			continue
		}
		b.WriteRune(r)
		if n++; n >= 100 {
			break
		}
	}
	return strings.TrimSpace(b.String())
}

var blockedSchemes = map[string]bool{"javascript": true, "data": true, "file": true, "vbscript": true, "about": true, "blob": true, "ftp": true, "http": false}

// validRedirectURI accepts https URLs, http only to this computer (127.0.0.1, ::1, localhost), and
// the private schemes native apps use (cursor://, vscode://, claude://…). No fragments or user info.
func validRedirectURI(raw string) bool {
	if len(raw) > 2000 {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Fragment != "" || u.User != nil || u.Scheme == "" {
		return false
	}
	switch u.Scheme {
	case "https":
		return u.Host != ""
	case "http":
		return isLoopback(u.Hostname())
	}
	return !blockedSchemes[u.Scheme] && len(u.Scheme) >= 3
}

func isLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// sameRedirect compares a requested redirect URI with a registered one. They must be equal; a
// loopback address may differ in its port (RFC 8252, an app listens on a free port).
func sameRedirect(registered, requested string) bool {
	if registered == requested {
		return true
	}
	a, err1 := url.Parse(registered)
	b, err2 := url.Parse(requested)
	if err1 != nil || err2 != nil || a.Scheme != "http" || b.Scheme != "http" || !isLoopback(a.Hostname()) || a.Hostname() != b.Hostname() {
		return false
	}
	return a.Path == b.Path && a.RawQuery == b.RawQuery
}

func remoteHost(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func (s *Server) trusted(host string) bool {
	ip := net.ParseIP(host)
	for _, n := range s.proxies {
		if ip != nil && n.Contains(ip) {
			return true
		}
	}
	return false
}

// clientIP is the address the request came from. When it comes through a trusted proxy, the address
// in X-Forwarded-For is used: read from the right, skipping trusted proxies, the first other address
// (anything a caller put further left is never believed).
func (s *Server) clientIP(r *http.Request) string {
	host := remoteHost(r)
	if !s.trusted(host) {
		return host
	}
	parts := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	for i := len(parts) - 1; i >= 0; i-- {
		p := strings.TrimSpace(parts[i])
		if net.ParseIP(p) == nil {
			return host
		}
		if !s.trusted(p) {
			return p
		}
	}
	return host
}

func (s *Server) fail(w http.ResponseWriter, what string, err error) {
	s.log.Error("oauth "+what+" failed", "error_type", fmt.Sprintf("%T", err))
	oauthError(w, http.StatusInternalServerError, "server_error", "Something went wrong.")
}
