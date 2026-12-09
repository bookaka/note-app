package oauth

import (
	"context"
	"errors"
	"net/http"
	"strings"
)

type tokenResponse struct {
	AccessToken  string `json:"access_token"`
	TokenType    string `json:"token_type"`
	ExpiresIn    int    `json:"expires_in"`
	RefreshToken string `json:"refresh_token"`
	Scope        string `json:"scope"`
	IDToken      string `json:"id_token,omitempty"`
}

func (s *Server) issue(r *http.Request, g Grant, scope []string, refresh, nonce string) (tokenResponse, error) {
	now := s.now()
	access, err := s.signAccess(g.UserID, g.ID, g.ClientID, scope, now)
	if err != nil {
		return tokenResponse{}, err
	}
	out := tokenResponse{AccessToken: access, TokenType: "Bearer", ExpiresIn: int(AccessLifetime.Seconds()), RefreshToken: refresh, Scope: strings.Join(scope, " ")}
	if contains(scope, ScopeOpenID) {
		email := ""
		if contains(scope, ScopeEmail) {
			if u, err := s.accounts.FindByID(r.Context(), g.UserID); err == nil && u != nil {
				email = u.Email
			}
		}
		out.IDToken, err = s.signID(g.UserID, email, g.ClientID, nonce, email != "", now)
		if err != nil {
			return tokenResponse{}, err
		}
	}
	return out, nil
}

func contains(list []string, v string) bool {
	for _, s := range list {
		if s == v {
			return true
		}
	}
	return false
}

func subset(part, whole []string) bool {
	for _, p := range part {
		if !contains(whole, p) {
			return false
		}
	}
	return true
}

func (s *Server) token(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxForm)
	if err := r.ParseForm(); err != nil {
		oauthError(w, http.StatusBadRequest, "invalid_request", "The body must be a form.")
		return
	}
	f := r.PostForm
	switch f.Get("grant_type") {
	case "authorization_code":
		s.codeGrant(w, r)
	case "refresh_token":
		s.refreshGrant(w, r)
	default:
		oauthError(w, http.StatusBadRequest, "unsupported_grant_type", "Use authorization_code or refresh_token.")
	}
}

func (s *Server) codeGrant(w http.ResponseWriter, r *http.Request) {
	f := r.PostForm
	code, err := s.store.TakeCode(r.Context(), hashOf(f.Get("code")), s.now())
	if err != nil || f.Get("code") == "" {
		oauthError(w, http.StatusBadRequest, "invalid_grant", "The code is wrong, used or expired.")
		return
	}
	if f.Get("client_id") != code.ClientID || f.Get("redirect_uri") != code.RedirectURI || !pkceOK(f.Get("code_verifier"), code.CodeChallenge) {
		oauthError(w, http.StatusBadRequest, "invalid_grant", "The code does not match this request.")
		return
	}
	if res := f.Get("resource"); res != "" && res != s.cfg.Resource {
		oauthError(w, http.StatusBadRequest, "invalid_target", "Unknown resource.")
		return
	}
	refresh, refreshHash := newSecret()
	now := s.now()
	g, err := s.store.CreateGrant(r.Context(), Grant{
		UserID: code.UserID, ClientID: code.ClientID, Scope: code.Scope, CreatedAt: now, RefreshExpiresAt: now.Add(RefreshLifetime),
	}, refreshHash)
	if err != nil {
		s.fail(w, "token", err)
		return
	}
	out, err := s.issue(r, g, code.Scope, refresh, code.Nonce)
	if err != nil {
		s.fail(w, "token", err)
		return
	}
	s.audit.Event("agent_grant_created", map[string]string{"user_id": g.UserID, "actor": g.ClientID})
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) refreshGrant(w http.ResponseWriter, r *http.Request) {
	f := r.PostForm
	presented := f.Get("refresh_token")
	if presented == "" || len(presented) > 200 {
		oauthError(w, http.StatusBadRequest, "invalid_request", "refresh_token is required.")
		return
	}
	refresh, refreshHash := newSecret()
	g, err := s.store.Rotate(r.Context(), hashOf(presented), refreshHash, s.now())
	switch {
	case errors.Is(err, ErrReuse):
		s.audit.Event("agent_grant_reuse", map[string]string{"reason": "refresh token reused"})
		oauthError(w, http.StatusBadRequest, "invalid_grant", "The refresh token was already used; sign in again.")
		return
	case errors.Is(err, ErrNotFound):
		oauthError(w, http.StatusBadRequest, "invalid_grant", "The refresh token is not valid.")
		return
	case err != nil:
		s.fail(w, "refresh", err)
		return
	}
	if id := f.Get("client_id"); id != "" && id != g.ClientID {
		_ = s.store.Revoke(r.Context(), g.UserID, g.ID)
		s.Forget(g.ID)
		oauthError(w, http.StatusBadRequest, "invalid_grant", "The refresh token belongs to another client.")
		return
	}
	scope := g.Scope
	if asked := strings.Fields(f.Get("scope")); len(asked) > 0 {
		if !subset(asked, g.Scope) {
			oauthError(w, http.StatusBadRequest, "invalid_scope", "A scope was not granted.")
			return
		}
		scope = asked
	}
	_ = s.store.Touch(r.Context(), g.ID, s.now())
	out, err := s.issue(r, g, scope, refresh, "")
	if err != nil {
		s.fail(w, "refresh", err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// revoke (RFC 7009) ends the grant that holds a refresh token. It answers 200 for any token.
func (s *Server) revoke(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxForm)
	if err := r.ParseForm(); err == nil {
		if t := r.PostForm.Get("token"); t != "" && len(t) <= 200 {
			_ = s.store.RevokeByRefresh(r.Context(), hashOf(t))
		}
	}
	w.WriteHeader(http.StatusOK)
}

// userinfo (OpenID Connect) answers for an access token that carries openid.
func (s *Server) userinfo(w http.ResponseWriter, r *http.Request) {
	token := bearer(r)
	p, err := s.Verify(r.Context(), token)
	if err != nil || !p.Has(ScopeOpenID) {
		w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
		oauthError(w, http.StatusUnauthorized, "invalid_token", "The access token is not valid.")
		return
	}
	out := map[string]string{"sub": p.UserID}
	if p.Has(ScopeEmail) {
		if u, err := s.accounts.FindByID(r.Context(), p.UserID); err == nil && u != nil {
			out["email"] = u.Email
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func bearer(r *http.Request) string {
	scheme, token, ok := strings.Cut(r.Header.Get("Authorization"), " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") || len(token) > 4096 {
		return ""
	}
	return token
}

// Bearer returns the bearer token of a request ("" when there is none), for the MCP endpoint.
func Bearer(r *http.Request) string { return bearer(r) }

// Revoke ends a grant of the user (the app's "connected apps" screen) and makes this server stop
// accepting its tokens at once.
func (s *Server) Revoke(ctx context.Context, userID, grantID string) error {
	if err := s.store.Revoke(ctx, userID, grantID); err != nil {
		return err
	}
	s.Forget(grantID)
	s.audit.Event("agent_grant_revoked", map[string]string{"user_id": userID})
	return nil
}

// Grants lists the agents a user has allowed.
func (s *Server) Grants(ctx context.Context, userID string) ([]Grant, error) {
	return s.store.List(ctx, userID, s.now())
}
