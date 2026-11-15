package httpapi

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"note/api/internal/auth"
)

// googleLimit is the number of calls per address and minute for the Google endpoints. They are
// public, write database rows and call the provider.
const (
	googleLimit  = 20
	googleWindow = time.Minute
)

func (r *Router) registerGoogle() {
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/google/start", Permission: Public, Handler: r.googleStart, BodyLimit: loginBodyLimit})
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/auth/google/callback", Permission: Public, Handler: r.googleCallback})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/exchange", Permission: Public, Handler: r.exchangeLoginCode, BodyLimit: loginBodyLimit})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/google/link/start", Permission: Authenticated, Handler: r.googleLinkStart, BodyLimit: loginBodyLimit})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/google/link/complete", Permission: Authenticated, Handler: r.googleLinkComplete, BodyLimit: loginBodyLimit})
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/auth/google", Permission: Authenticated, Handler: r.googleUnlink})
}

type startRequest struct {
	RedirectURI   string `json:"redirect_uri"`
	CodeChallenge string `json:"code_challenge"`
}

// limited answers 429 when the address has used its budget for this endpoint.
func (r *Router) limited(c *gin.Context, endpoint string) bool {
	if wait := r.deps.Auth.Limiter.Allow(endpoint + "|" + c.ClientIP()); wait > 0 {
		Fail(c, ErrRateLimited(int(math.Ceil(wait.Seconds()))))
		return true
	}
	return false
}

// flow returns the Google flow, or answers the request. A server without Google settings answers
// "not found" (the feature is off); a provider that cannot be reached answers 500.
func (r *Router) flow(c *gin.Context) *auth.GoogleFlow {
	g, err := r.deps.Auth.Google(c.Request.Context())
	switch {
	case errors.Is(err, auth.ErrGoogleNotConfigured):
		Fail(c, ErrNotFound())
	case err != nil:
		r.deps.Logger.Error("google provider unavailable", "request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", err))
		Fail(c, ErrInternal())
	default:
		return g
	}
	return nil
}

func (r *Router) googleStart(c *gin.Context) {
	if r.limited(c, "google-start") {
		return
	}
	var in startRequest
	if !BindJSON(c, &in) {
		return
	}
	g := r.flow(c)
	if g == nil {
		return
	}
	url, err := g.Start(c.Request.Context(), in.RedirectURI, in.CodeChallenge)
	if err != nil {
		Fail(c, ErrValidation("The redirect_uri or the code_challenge is not valid."))
		return
	}
	c.JSON(http.StatusOK, gin.H{"authorization_url": url})
}

type linkStartRequest struct {
	RedirectURI   string `json:"redirect_uri"`
	CodeChallenge string `json:"code_challenge"`
	Password      string `json:"password"`
}

// googleLinkStart begins linking Google to the signed-in account. The account's password is asked
// again (RI24): a stolen bearer token alone must not be able to attach its holder's Google identity,
// which would outlive "sign out everywhere". Wrong passwords count in the sign-in throttle; the
// answer is 400, not 401, so the app does not take it for an ended session.
func (r *Router) googleLinkStart(c *gin.Context) {
	if r.limited(c, "google-link-start") {
		return
	}
	var in linkStartRequest
	if !BindJSON(c, &in) {
		return
	}
	userID := c.GetString(ctxUserID)
	if in.Password == "" || len(in.Password) > 1024 {
		Fail(c, ErrValidation("password is required."))
		return
	}
	throttleKey, address := "user:"+userID, c.ClientIP()
	if wait := r.deps.Auth.Throttle.Reserve(throttleKey, address); wait > 0 {
		Fail(c, ErrRateLimited(int(math.Ceil(wait.Seconds()))))
		return
	}
	user, err := r.deps.Auth.Accounts.FindByID(c.Request.Context(), userID)
	if err != nil {
		r.deps.Auth.Throttle.Release(throttleKey, address)
		if errors.Is(err, auth.ErrUserNotFound) {
			Fail(c, ErrUnauthenticated())
			return
		}
		r.deps.Logger.Error("link start failed", "request_id", c.GetString(ctxRequestID))
		Fail(c, ErrInternal())
		return
	}
	if !auth.CheckPassword(user.PasswordHash, in.Password) {
		Fail(c, ErrValidation("The password is not correct.")) // the reservation stays counted
		return
	}
	r.deps.Auth.Throttle.Success(throttleKey, address)
	has, err := r.deps.Auth.Accounts.HasIdentity(c.Request.Context(), userID, "google")
	if err != nil {
		r.deps.Logger.Error("link start failed", "request_id", c.GetString(ctxRequestID))
		Fail(c, ErrInternal())
		return
	}
	if has {
		Fail(c, ErrConflict("Google is already linked to this account."))
		return
	}
	g := r.flow(c)
	if g == nil {
		return
	}
	url, err := g.StartLink(c.Request.Context(), userID, in.RedirectURI, in.CodeChallenge)
	if err != nil {
		Fail(c, ErrValidation("The redirect_uri or the code_challenge is not valid."))
		return
	}
	c.JSON(http.StatusOK, gin.H{"authorization_url": url})
}

// googleCallback is opened by the user's browser after Google. Every outcome with a known flow is a
// redirect to the app (with a code, linked=1, or a short error code); an unknown state has no
// trusted place to redirect to and answers 400.
func (r *Router) googleCallback(c *gin.Context) {
	if r.limited(c, "google-callback") {
		return
	}
	g := r.flow(c)
	if g == nil {
		return
	}
	state := c.Query("state")
	var target string
	var err error
	if c.Query("error") != "" {
		target, err = g.ProviderError(c.Request.Context(), state)
	} else {
		target, err = g.Callback(c.Request.Context(), state, c.Query("code"))
		if err != nil && target != "" {
			// The reason stays in the log (by type only); the app only gets a short code.
			r.deps.Logger.Info("google sign-in refused", "request_id", c.GetString(ctxRequestID), "reason", errorClass(err))
		}
	}
	if target == "" {
		Fail(c, ErrValidation("The sign-in link is not valid or has expired."))
		return
	}
	c.Header("Referrer-Policy", "no-referrer") // the code is in the Location header: never leak it onward
	c.Redirect(http.StatusFound, target)
}

// errorClass maps a flow error to a fixed word for the log. Messages are never logged: they can
// be built from provider data.
func errorClass(err error) string {
	switch {
	case errors.Is(err, auth.ErrUnknownIdentity):
		return "unknown_identity"
	case errors.Is(err, auth.ErrIdentityTaken):
		return "identity_taken"
	case errors.Is(err, auth.ErrAlreadyLinked):
		return "already_linked"
	case errors.Is(err, auth.ErrBadState):
		return "bad_state"
	default:
		return "verification_failed"
	}
}

type exchangeRequest struct {
	Code         string `json:"code"`
	CodeVerifier string `json:"code_verifier"`
}

func (r *Router) exchangeLoginCode(c *gin.Context) {
	if r.limited(c, "exchange") {
		return
	}
	var in exchangeRequest
	if !BindJSON(c, &in) {
		return
	}
	if len(in.Code) == 0 || len(in.Code) > 200 || len(in.CodeVerifier) == 0 || len(in.CodeVerifier) > 128 {
		Fail(c, ErrValidation("code and code_verifier are required."))
		return
	}
	a := r.deps.Auth
	userID, err := auth.ExchangeLoginCode(c.Request.Context(), a.Flows, time.Now, in.Code, in.CodeVerifier)
	if err != nil {
		Fail(c, ErrUnauthenticated())
		return
	}
	user, err := a.Accounts.FindByID(c.Request.Context(), userID)
	if errors.Is(err, auth.ErrUserNotFound) {
		Fail(c, ErrUnauthenticated()) // disabled after the code was issued
		return
	}
	if err != nil {
		r.deps.Logger.Error("exchange failed", "request_id", c.GetString(ctxRequestID))
		Fail(c, ErrInternal())
		return
	}
	pair, err := a.Store.Create(c.Request.Context(), user.ID, c.GetHeader("X-Client-Platform"))
	if err != nil {
		r.deps.Logger.Error("exchange could not create a session", "request_id", c.GetString(ctxRequestID))
		Fail(c, ErrInternal())
		return
	}
	// The LoginResponse, as for a password sign-in: the token pair and the user (Cache-Control:
	// no-store is set for every /v1/auth/ route).
	answer := auth.TokenPairJSON(pair)
	answer["user"] = auth.PublicUser(user)
	c.JSON(http.StatusOK, answer)
}

// googleLinkComplete finishes a link. Only the signed-in session that started the flow, holding the
// PKCE verifier, can do it: a stranger who approved the Google prompt holds no verifier and no
// session of the account.
func (r *Router) googleLinkComplete(c *gin.Context) {
	if r.limited(c, "google-link-complete") {
		return
	}
	var in exchangeRequest
	if !BindJSON(c, &in) {
		return
	}
	if len(in.Code) == 0 || len(in.Code) > 200 || len(in.CodeVerifier) == 0 || len(in.CodeVerifier) > 128 {
		Fail(c, ErrValidation("code and code_verifier are required."))
		return
	}
	a := r.deps.Auth
	err := auth.CompleteLink(c.Request.Context(), a.Flows, a.Accounts, time.Now, c.GetString(ctxUserID), in.Code, in.CodeVerifier)
	switch {
	case err == nil:
		c.Status(http.StatusNoContent)
	case errors.Is(err, auth.ErrBadCode):
		Fail(c, ErrValidation("The link code is not valid, has expired, or was already used."))
	case errors.Is(err, auth.ErrIdentityTaken), errors.Is(err, auth.ErrAlreadyLinked):
		Fail(c, ErrConflict("This Google account cannot be linked."))
	case errors.Is(err, auth.ErrUserNotFound):
		Fail(c, ErrUnauthenticated())
	default:
		r.deps.Logger.Error("link completion failed", "request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", err))
		Fail(c, ErrInternal())
	}
}

func (r *Router) googleUnlink(c *gin.Context) {
	err := r.deps.Auth.Accounts.UnlinkIdentity(c.Request.Context(), c.GetString(ctxUserID), "google")
	switch {
	case errors.Is(err, auth.ErrLastMethod):
		Fail(c, ErrConflict("Google is the only way to sign in to this account. Set a password first."))
	case errors.Is(err, auth.ErrUserNotFound):
		Fail(c, ErrUnauthenticated())
	case err != nil:
		r.deps.Logger.Error("unlink failed", "request_id", c.GetString(ctxRequestID))
		Fail(c, ErrInternal())
	default:
		c.Status(http.StatusNoContent)
	}
}
