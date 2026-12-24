package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/apperr"
	"note/api/internal/audit"
	"note/api/internal/auth"
)

// ctxSessionID is the session of the request's access token (set by authn).
const ctxSessionID = "session_id"

// loginBodyLimit caps the sign-in and refresh requests: an email and a password, or a refresh
// token, need far less than 1 MiB.
const loginBodyLimit = 8 << 10

// passwordBodyLimit caps the change-password request: two passwords of at most 1024 bytes each,
// even when every byte is written as a six-character JSON escape, fit in 16 KiB.
const passwordBodyLimit = 16 << 10

// maxPasswordInput is the longest password read at all (bcrypt takes 72, the sign-in form allows 1024).
const maxPasswordInput = 1024

// maxRefreshToken is the longest refresh token read (a real one is 46 characters).
const maxRefreshToken = 200

// Refresh is limited per address: 30 calls a minute. An app refreshes once per 15 minutes.
const (
	refreshPerMinute = 30
	refreshWindow    = time.Minute
)

// SessionStore starts, rotates and ends sessions (auth.Sessions).
type SessionStore interface {
	Create(ctx context.Context, userID, label string) (auth.Pair, error)
	Refresh(ctx context.Context, refreshToken string) (auth.Pair, error)
	Revoke(ctx context.Context, sessionID string) error
	RevokeAll(ctx context.Context, userID string) error
	RevokeOthersTx(ctx context.Context, tx pgx.Tx, userID, keepSessionID string) error
	ReissueTx(ctx context.Context, tx pgx.Tx, sessionID string) (auth.Pair, error)
}

// AuthDeps are the sign-in pieces.
type AuthDeps struct {
	Accounts auth.Directory
	Store    SessionStore
	Throttle *auth.Throttle
	// Flows keeps pending Google flows and one-time login codes.
	Flows auth.FlowStore
	// Google builds the Google flow on first use (see auth.LazyGoogle); it returns
	// auth.ErrGoogleNotConfigured when no client id and secret are set.
	Google func(ctx context.Context) (*auth.GoogleFlow, error)
	// Limiter limits the public Google endpoints per address.
	Limiter *auth.Limiter
	// Boss serves POST /login (Authboss behind the bearer-token layer); see auth.NewBossHandler.
	Boss http.Handler
	// RefreshLimiter limits POST /v1/auth/refresh per address; nil means 30 a minute.
	RefreshLimiter *auth.Limiter
	// Pool holds the transaction of POST /v1/auth/password (hash, other sessions, this session's pair).
	Pool *pgxpool.Pool
	// Audit gets one line per password change (ids only); nil writes nothing.
	Audit *audit.Logger
}

func (r *Router) registerAuth() {
	r.refreshLimiter = r.deps.Auth.RefreshLimiter
	if r.refreshLimiter == nil {
		r.refreshLimiter = auth.NewLimiter(time.Now, refreshPerMinute, refreshWindow)
	}
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/login", Permission: Public, Handler: r.login, BodyLimit: loginBodyLimit})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/refresh", Permission: Public, Handler: r.refresh, BodyLimit: loginBodyLimit})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/logout", Permission: Authenticated, Handler: r.logout})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/logout-all", Permission: Authenticated, Handler: r.logoutAll})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/password", Permission: Authenticated, Handler: r.changePassword, BodyLimit: passwordBodyLimit})
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/me", Permission: Authenticated, Handler: r.me})
	r.registerGoogle()
	r.registerSignup()
}

// statusWriter records the status Authboss wrote, so the throttle can count failures and successes.
type statusWriter struct {
	http.ResponseWriter
	status int
}

// Unwrap lets http.ResponseController reach the real writer.
func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *statusWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.ResponseWriter.Write(b)
}

// login checks the throttle, hands the request to Authboss, and updates the throttle from the
// answer. A locked pair or address gets 429 with Retry-After for any identifier, existing or not.
func (r *Router) login(c *gin.Context) {
	a := r.deps.Auth
	raw, err := io.ReadAll(c.Request.Body)
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			Fail(c, &APIError{Status: http.StatusRequestEntityTooLarge, Code: CodePayloadTooLarge, Message: "The request is too large."})
			return
		}
		Fail(c, ErrValidation("The request body is not valid."))
		return
	}
	identifier := peekIdentifier(raw)
	address := c.ClientIP()
	// Reserve checks and counts in one step, BEFORE the slow password check, so a burst of parallel
	// guesses cannot all pass the check first.
	if wait := a.Throttle.Reserve(identifier, address); wait > 0 {
		Fail(c, ErrRateLimited(int(math.Ceil(wait.Seconds()))))
		return
	}

	// Authboss gets its own copy of the request, with the path it routes on; the original (and
	// anything that logs or validates it later) keeps its real path.
	req := c.Request.Clone(c.Request.Context())
	req.Body = io.NopCloser(bytes.NewReader(raw))
	req.URL.Path = "/login"
	sw := &statusWriter{ResponseWriter: c.Writer}
	a.Boss.ServeHTTP(sw, req)
	switch sw.status {
	case http.StatusUnauthorized:
		// a wrong password: the reservation stays counted
	case http.StatusOK:
		a.Throttle.Success(identifier, address)
	default:
		// a malformed request or a server error was not a password guess: give the count back, so
		// junk cannot be used to lock someone out
		a.Throttle.Release(identifier, address)
	}
}

// peekIdentifier reads the typed email (whatever it holds, a username too) for the throttle key.
// Anything unreadable gives "".
func peekIdentifier(raw []byte) string {
	var in struct {
		Email string `json:"email"`
	}
	if json.Unmarshal(raw, &in) != nil {
		return ""
	}
	return in.Email
}

type refreshRequest struct {
	RefreshToken string `json:"refresh_token"`
}

// refresh trades a refresh token for a new pair (rotation; see auth.Sessions.Refresh). An unknown,
// ended or reused token is 401, like a bad access token. Calls are limited per address.
func (r *Router) refresh(c *gin.Context) {
	if wait := r.refreshLimiter.Allow(c.ClientIP()); wait > 0 {
		Fail(c, ErrRateLimited(int(math.Ceil(wait.Seconds()))))
		return
	}
	var in refreshRequest
	if !BindJSON(c, &in) {
		return
	}
	if in.RefreshToken == "" || len(in.RefreshToken) > maxRefreshToken {
		Fail(c, ErrValidation("refresh_token is required."))
		return
	}
	pair, err := r.deps.Auth.Store.Refresh(c.Request.Context(), in.RefreshToken)
	if errors.Is(err, apperr.ErrNoSession) {
		Fail(c, ErrUnauthenticated())
		return
	}
	if err != nil {
		r.deps.Logger.Error("refresh failed", "request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", err))
		Fail(c, ErrInternal())
		return
	}
	c.JSON(http.StatusOK, auth.TokenPairJSON(pair))
}

// logout ends the session of the request's access token, and this server forgets it at once
// (other servers learn it from the revoke announcement).
func (r *Router) logout(c *gin.Context) {
	sessionID := c.GetString(ctxSessionID)
	err := r.deps.Auth.Store.Revoke(c.Request.Context(), sessionID)
	r.deps.Sessions.Forget(sessionID)
	if err != nil {
		r.deps.Logger.Error("logout failed", "request_id", c.GetString(ctxRequestID))
		Fail(c, ErrInternal())
		return
	}
	c.Status(http.StatusNoContent)
}

func (r *Router) logoutAll(c *gin.Context) {
	userID := c.GetString(ctxUserID)
	err := r.deps.Auth.Store.RevokeAll(c.Request.Context(), userID)
	r.deps.Sessions.ForgetUser(userID)
	if err != nil {
		r.deps.Logger.Error("logout-all failed", "request_id", c.GetString(ctxRequestID))
		Fail(c, ErrInternal())
		return
	}
	c.Status(http.StatusNoContent)
}

type changePasswordRequest struct {
	CurrentPassword string `json:"current_password"`
	NewPassword     string `json:"new_password"`
}

// changePassword sets a new password for the signed-in user, ends every OTHER session of the user
// and answers a new pair for this device (the device that changed it stays signed in). A wrong
// current password is 401 and counts toward the sign-in throttle, keyed by user id and address.
// The new hash, the end of the other sessions and this session's new pair are one transaction.
func (r *Router) changePassword(c *gin.Context) {
	a := r.deps.Auth
	ctx := c.Request.Context()
	userID, sessionID := c.GetString(ctxUserID), c.GetString(ctxSessionID)
	var in changePasswordRequest
	if !BindJSON(c, &in) {
		return
	}
	if in.CurrentPassword == "" || len(in.CurrentPassword) > maxPasswordInput {
		Fail(c, ErrValidation("current_password is required."))
		return
	}
	if err := auth.ValidateNewPassword(in.NewPassword); err != nil {
		Fail(c, ErrValidation(err.Error()))
		return
	}
	if a.Pool == nil {
		r.deps.Logger.Error("change password is not wired", "request_id", c.GetString(ctxRequestID))
		Fail(c, ErrInternal())
		return
	}
	// The same throttle as the account-linking password check; Reserve counts the attempt BEFORE the
	// slow hash check, so parallel guesses cannot all slip through.
	throttleKey, address := "user:"+userID, c.ClientIP()
	if wait := a.Throttle.Reserve(throttleKey, address); wait > 0 {
		Fail(c, ErrRateLimited(int(math.Ceil(wait.Seconds()))))
		return
	}
	fail := func(err *APIError, guess bool) {
		if !guess {
			a.Throttle.Release(throttleKey, address) // not a password guess: give the count back
		}
		Fail(c, err)
	}
	user, err := a.Accounts.FindByID(ctx, userID)
	if errors.Is(err, auth.ErrUserNotFound) {
		fail(ErrUnauthenticated(), false)
		return
	}
	if err != nil {
		r.deps.Logger.Error("change password failed", "request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", err))
		fail(ErrInternal(), false)
		return
	}
	if !auth.CheckPassword(user.PasswordHash, in.CurrentPassword) {
		fail(wrongCurrentPassword(), true) // the reservation stays counted
		return
	}
	newHash, err := auth.HashPassword(in.NewPassword)
	if err != nil {
		r.deps.Logger.Error("change password failed", "request_id", c.GetString(ctxRequestID))
		fail(ErrInternal(), false)
		return
	}
	pair, err := auth.ChangePassword(ctx, a.Pool, a.Store, user.ID, sessionID, user.PasswordHash, newHash)
	// The other sessions may be gone whether or not the answer says so: forget them here at once
	// (the revoke announcement tells other servers). This session is alive, so its next request
	// reads the store again and works.
	r.deps.Sessions.ForgetUser(userID)
	switch {
	case errors.Is(err, auth.ErrPasswordChanged):
		fail(wrongCurrentPassword(), true) // another change won the race: this "current" password is stale
		return
	case errors.Is(err, apperr.ErrNoSession):
		fail(ErrUnauthenticated(), false)
		return
	case err != nil:
		r.deps.Logger.Error("change password failed", "request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", err))
		fail(ErrInternal(), false)
		return
	}
	a.Throttle.Success(throttleKey, address)
	a.Audit.Event("password_changed", map[string]string{"user_id": userID, "session_id": sessionID, "actor": "user"})
	c.JSON(http.StatusOK, auth.TokenPairJSON(pair))
}

func wrongCurrentPassword() *APIError {
	// 403, not 401: the app treats 401 as "the session may have ended"; a typo must not look like that.
	return &APIError{Status: http.StatusForbidden, Code: CodeCurrentPasswordWrong, Message: "The current password is not correct."}
}

type userView struct {
	ID       string  `json:"id"`
	Email    string  `json:"email"`
	Username *string `json:"username"`
}

func viewOf(u *auth.User) userView {
	v := userView{ID: u.ID, Email: u.Email}
	if u.Username != "" {
		name := u.Username
		v.Username = &name
	}
	return v
}

func (r *Router) me(c *gin.Context) {
	u, err := r.deps.Auth.Accounts.FindByID(c.Request.Context(), c.GetString(ctxUserID))
	if errors.Is(err, auth.ErrUserNotFound) {
		Fail(c, ErrUnauthenticated()) // the account was disabled after the session was checked
		return
	}
	if err != nil {
		r.deps.Logger.Error("me failed", "request_id", c.GetString(ctxRequestID))
		Fail(c, ErrInternal())
		return
	}
	methods := []string{}
	if strings.TrimSpace(u.PasswordHash) != "" {
		methods = append(methods, "password")
	}
	if has, err := r.deps.Auth.Accounts.HasIdentity(c.Request.Context(), u.ID, "google"); err == nil && has {
		methods = append(methods, "google")
	}
	c.JSON(http.StatusOK, gin.H{"user": viewOf(u), "methods": methods})
}
