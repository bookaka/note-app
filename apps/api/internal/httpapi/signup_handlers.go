package httpapi

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"note/api/internal/auth"
	"note/api/internal/signup"
)

// CodeEmailLinkInvalid is an unknown, used or expired link from an email.
const CodeEmailLinkInvalid = "email_link_invalid"

// SignupService is what the sign-up and password-reset routes need (package signup).
type SignupService interface {
	Open() bool
	RequestSignUp(ctx context.Context, email, lang string) error
	RequestReset(ctx context.Context, email, lang string) error
	ConfirmSignUp(ctx context.Context, token, password string) (userID string, err error)
	ConfirmReset(ctx context.Context, token, password string) (userID, email string, err error)
}

// SignupLimiters are the rate limiters of these routes; nil fields get the defaults.
type SignupLimiters struct {
	Address *auth.Limiter // per network address, all routes together
	Email   *auth.Limiter // per email address, so nobody's mailbox can be flooded
}

func (r *Router) registerSignup() {
	if r.signupLimits.Address == nil {
		r.signupLimits.Address = auth.NewLimiter(time.Now, 20, 10*time.Minute)
	}
	if r.signupLimits.Email == nil {
		r.signupLimits.Email = auth.NewLimiter(time.Now, 3, time.Hour)
	}
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/auth/options", Permission: Public, Handler: r.authOptions})
	if r.deps.Signup == nil {
		return
	}
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/reset", Permission: Public, Handler: r.requestReset, BodyLimit: loginBodyLimit})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/reset/confirm", Permission: Public, Handler: r.confirmReset, BodyLimit: passwordBodyLimit})
	if r.deps.Signup.Open() {
		r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/sign-up", Permission: Public, Handler: r.requestSignUp, BodyLimit: loginBodyLimit})
		r.Register(Spec{Method: http.MethodPost, Path: "/v1/auth/sign-up/confirm", Permission: Public, Handler: r.confirmSignUp, BodyLimit: passwordBodyLimit})
	}
}

// authOptions tells the sign-in screens which ways this server offers, so they show no button that
// cannot work.
func (r *Router) authOptions(c *gin.Context) {
	s := r.deps.Signup
	c.JSON(http.StatusOK, gin.H{"sign_up": s != nil && s.Open(), "password_reset": s != nil})
}

type emailRequest struct {
	Email    string `json:"email"`
	Language string `json:"language"`
}

type linkRequest struct {
	Token    string `json:"token"`
	Password string `json:"password"`
}

func (r *Router) signupLimited(c *gin.Context, l *auth.Limiter, key string) bool {
	if wait := l.Allow(key); wait > 0 {
		Fail(c, ErrRateLimited(int(math.Ceil(wait.Seconds()))))
		return true
	}
	return false
}

// signupError maps a signup error to the contract.
func (r *Router) signupError(c *gin.Context, err error) {
	var weak signup.WeakPassword
	switch {
	case errors.Is(err, signup.ErrInvalidEmail):
		Fail(c, ErrValidation("The email address is not valid."))
	case errors.As(err, &weak):
		Fail(c, ErrValidation(weak.Error()))
	case errors.Is(err, signup.ErrLinkInvalid):
		Fail(c, &APIError{Status: http.StatusNotFound, Code: CodeEmailLinkInvalid, Message: "This link is not valid. It may have expired or been used."})
	case errors.Is(err, signup.ErrClosed):
		Fail(c, ErrNotFound())
	case errors.Is(err, signup.ErrBusy):
		Fail(c, ErrRateLimited(30))
	case errors.Is(err, auth.ErrAccountLimit):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeAccountLimitReached, Message: "The server has no room for another account. Ask the person who runs it."})
	case errors.Is(err, auth.ErrAccountExists):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeAccountExists, Message: "An account with that email exists. Sign in instead."})
	default:
		r.deps.Logger.Error("sign-up request failed", "request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", err))
		Fail(c, ErrInternal())
	}
}

// requestEmail runs one of the two "send me a link" requests. The answer is the same whether or not
// the address has an account.
func (r *Router) requestEmail(c *gin.Context, send func(ctx context.Context, email, lang string) error) {
	if r.signupLimited(c, r.signupLimits.Address, c.ClientIP()) {
		return
	}
	var in emailRequest
	if !BindJSON(c, &in) {
		return
	}
	if in.Language != "vi" {
		in.Language = "en"
	}
	if !auth.ValidEmail(strings.TrimSpace(in.Email)) {
		r.signupError(c, signup.ErrInvalidEmail)
		return
	}
	if r.signupLimited(c, r.signupLimits.Email, strings.ToLower(strings.TrimSpace(in.Email))) {
		return
	}
	if err := send(c.Request.Context(), in.Email, in.Language); err != nil {
		r.signupError(c, err)
		return
	}
	c.Status(http.StatusAccepted)
}

func (r *Router) requestSignUp(c *gin.Context) { r.requestEmail(c, r.deps.Signup.RequestSignUp) }
func (r *Router) requestReset(c *gin.Context)  { r.requestEmail(c, r.deps.Signup.RequestReset) }

// linkBody reads a link's secret and the chosen password.
func (r *Router) linkBody(c *gin.Context) (linkRequest, bool) {
	var in linkRequest
	if r.signupLimited(c, r.signupLimits.Address, c.ClientIP()) || !BindJSON(c, &in) {
		return in, false
	}
	if len(in.Password) > maxPasswordInput {
		Fail(c, ErrValidation("The password is too long."))
		return in, false
	}
	return in, true
}

// confirmSignUp creates the account and starts its first session. If the session cannot be started
// the account still exists and the person signs in with the password they chose.
func (r *Router) confirmSignUp(c *gin.Context) {
	in, ok := r.linkBody(c)
	if !ok {
		return
	}
	userID, err := r.deps.Signup.ConfirmSignUp(c.Request.Context(), in.Token, in.Password)
	if err != nil {
		r.signupError(c, err)
		return
	}
	r.firstSession(c, userID)
}

// confirmReset sets the new password. Every session has ended, so the person signs in again; the
// sign-in lock their failed guesses may have caused is lifted for this address.
func (r *Router) confirmReset(c *gin.Context) {
	in, ok := r.linkBody(c)
	if !ok {
		return
	}
	userID, email, err := r.deps.Signup.ConfirmReset(c.Request.Context(), in.Token, in.Password)
	if err != nil {
		r.signupError(c, err)
		return
	}
	r.deps.Sessions.ForgetUser(userID)
	r.deps.Auth.Throttle.Clear(email, c.ClientIP())
	c.Status(http.StatusNoContent)
}
