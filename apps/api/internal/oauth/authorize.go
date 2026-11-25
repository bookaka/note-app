package oauth

import (
	"net/http"
	"net/url"
	"strings"

	"note/api/internal/auth"
)

// maxForm bounds every form and JSON body of the protocol endpoints.
const maxForm = 16 << 10

// dummyHash lets a sign-in for an unknown email take as long as one for a real account.
var dummyHash, _ = auth.HashPassword("not a real password")

// parseScope reads a space-separated scope. Names the server does not offer are dropped; with
// nothing left it asks for the four data scopes.
func parseScope(raw string) []string {
	want := map[string]bool{}
	for _, f := range strings.Fields(raw) {
		want[f] = true
	}
	var out []string
	for _, s := range AllScopes {
		if want[s] {
			out = append(out, s)
		}
	}
	if len(out) == 0 {
		return []string{ScopeNotesRead, ScopeNotesWrite, ScopeTasksRead, ScopeTasksWrite}
	}
	return out
}

func redirectWith(w http.ResponseWriter, r *http.Request, base string, params map[string]string) {
	u, err := url.Parse(base)
	if err != nil {
		http.Error(w, "bad redirect", http.StatusBadRequest)
		return
	}
	q := u.Query()
	for k, v := range params {
		if v != "" {
			q.Set(k, v)
		}
	}
	u.RawQuery = q.Encode()
	http.Redirect(w, r, u.String(), http.StatusSeeOther)
}

// authorize starts a request. Until the client and the redirect URI are known to be right, problems
// are shown to the person and never sent to the redirect URI.
func (s *Server) authorize(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	lang := pageLang(r)
	client, err := s.store.Client(r.Context(), q.Get("client_id"))
	if err != nil {
		s.page(w, http.StatusBadRequest, lang, "errorPage", pageData{Message: msg(lang, "unknownClient")})
		return
	}
	redirect := q.Get("redirect_uri")
	if redirect == "" && len(client.RedirectURIs) == 1 {
		redirect = client.RedirectURIs[0]
	}
	ok := false
	for _, reg := range client.RedirectURIs {
		if sameRedirect(reg, redirect) {
			ok = true
			break
		}
	}
	if !ok {
		s.page(w, http.StatusBadRequest, lang, "errorPage", pageData{Message: msg(lang, "badRedirect")})
		return
	}
	state := q.Get("state")
	fail := func(code, desc string) {
		redirectWith(w, r, redirect, map[string]string{"error": code, "error_description": desc, "state": state, "iss": s.cfg.BaseURL})
	}
	if q.Get("response_type") != "code" {
		fail("unsupported_response_type", "Only the code flow is supported.")
		return
	}
	challenge := q.Get("code_challenge")
	if q.Get("code_challenge_method") != "S256" || len(challenge) < 43 || len(challenge) > 128 {
		fail("invalid_request", "PKCE with S256 is required.")
		return
	}
	if res := q.Get("resource"); res != "" && res != s.cfg.Resource {
		fail("invalid_target", "Unknown resource.")
		return
	}
	secret, hash := newSecret()
	req := Request{
		ClientID: client.ID, RedirectURI: redirect, Scope: parseScope(q.Get("scope")), State: state,
		CodeChallenge: challenge, Nonce: q.Get("nonce"), Resource: q.Get("resource"),
		ExpiresAt: s.now().Add(RequestLifetime),
	}
	if len(req.State) > 512 || len(req.Nonce) > 512 {
		fail("invalid_request", "state or nonce is too long.")
		return
	}
	if err := s.store.SaveRequest(r.Context(), hash, req); err != nil {
		s.fail(w, "authorize", err)
		return
	}
	s.page(w, http.StatusOK, lang, "loginPage", pageData{Request: secret, ClientName: client.Name, Returns: returnsOf(redirect), Providers: providerRows(s.providers)})
}

func (s *Server) loadRequest(w http.ResponseWriter, r *http.Request) (Request, [32]byte, string, bool) {
	lang := pageLang(r)
	if err := r.ParseForm(); err != nil {
		s.page(w, http.StatusBadRequest, lang, "errorPage", pageData{Message: msg(lang, "expired")})
		return Request{}, [32]byte{}, lang, false
	}
	secret := r.PostForm.Get("request")
	hash := hashOf(secret)
	req, err := s.store.Request(r.Context(), hash, s.now())
	if err != nil || secret == "" {
		s.page(w, http.StatusBadRequest, lang, "errorPage", pageData{Message: msg(lang, "expired")})
		return Request{}, [32]byte{}, lang, false
	}
	return req, hash, lang, true
}

func (s *Server) clientName(r *http.Request, id string) string {
	c, err := s.store.Client(r.Context(), id)
	if err != nil {
		return ""
	}
	return c.Name
}

// login checks the password and shows the consent step. A wrong password answers like an unknown
// email; attempts are throttled like the app's own sign-in.
func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxForm)
	req, hash, lang, ok := s.loadRequest(w, r)
	if !ok {
		return
	}
	email := strings.TrimSpace(r.PostForm.Get("email"))
	password := r.PostForm.Get("password")
	name := s.clientName(r, req.ClientID)
	retry := func(status int, key string) {
		s.page(w, status, lang, "loginPage", pageData{Request: r.PostForm.Get("request"), ClientName: name, Returns: returnsOf(req.RedirectURI), Message: msg(lang, key), Email: email, Providers: providerRows(s.providers)})
	}
	address := s.clientIP(r)
	if wait := s.throttle.Reserve(email, address); wait > 0 {
		retry(http.StatusTooManyRequests, "throttled")
		return
	}
	u, err := s.accounts.FindByEmail(r.Context(), email)
	hashToCheck := dummyHash
	if err == nil && u != nil {
		hashToCheck = u.PasswordHash
	}
	good := auth.CheckPassword(hashToCheck, password) && err == nil && u != nil && u.PasswordHash != ""
	if !good {
		retry(http.StatusUnauthorized, "badLogin") // the reservation stays counted
		return
	}
	s.throttle.Success(email, address)
	if err := s.store.SetRequestUser(r.Context(), hash, u.ID); err != nil {
		s.fail(w, "login", err)
		return
	}
	s.page(w, http.StatusOK, lang, "consentPage", pageData{
		Request: r.PostForm.Get("request"), ClientName: name, Returns: returnsOf(req.RedirectURI), Email: u.Email, Scopes: scopeRows(lang, req.Scope),
	})
}

// consent ends the request: the person allowed (with the scopes they kept) or refused.
func (s *Server) consent(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxForm)
	req, hash, _, ok := s.loadRequest(w, r)
	if !ok {
		return
	}
	if req.UserID == "" {
		http.Error(w, "sign in first", http.StatusForbidden)
		return
	}
	_ = s.store.DeleteRequest(r.Context(), hash)
	back := func(params map[string]string) {
		params["state"] = req.State
		params["iss"] = s.cfg.BaseURL
		redirectWith(w, r, req.RedirectURI, params)
	}
	if r.PostForm.Get("decision") != "allow" {
		back(map[string]string{"error": "access_denied", "error_description": "The person did not allow access."})
		return
	}
	// only scopes that were asked for can be kept; the person may drop some
	asked := map[string]bool{}
	for _, sc := range req.Scope {
		asked[sc] = true
	}
	var kept []string
	for _, sc := range r.PostForm["scope"] {
		if asked[sc] {
			kept = append(kept, sc)
			delete(asked, sc)
		}
	}
	if !hasDataScope(kept) {
		back(map[string]string{"error": "access_denied", "error_description": "No access was allowed."})
		return
	}
	code, codeHash := newSecret()
	if err := s.store.SaveCode(r.Context(), codeHash, Code{
		ClientID: req.ClientID, UserID: req.UserID, RedirectURI: req.RedirectURI, Scope: kept,
		CodeChallenge: req.CodeChallenge, Nonce: req.Nonce, Resource: req.Resource, ExpiresAt: s.now().Add(CodeLifetime),
	}); err != nil {
		s.fail(w, "consent", err)
		return
	}
	back(map[string]string{"code": code})
}

func hasDataScope(scopes []string) bool {
	for _, s := range scopes {
		if s != ScopeOpenID && s != ScopeEmail {
			return true
		}
	}
	return false
}
