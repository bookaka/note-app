package httpapi

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"note/api/internal/account"
	"note/api/internal/auth"
)

func (r *Router) registerAccount() {
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/account/erase", Permission: Authenticated, Handler: r.eraseAccount, BodyLimit: passwordBodyLimit})
}

type eraseAccountRequest struct {
	// ConfirmEmail is the account's own email, typed again so a stray tap cannot erase anything.
	ConfirmEmail string `json:"confirm_email"`
	// Password is needed when the account has one (an account that signs in with Google has none).
	Password string `json:"password"`
}

// eraseAccount deletes the signed-in person's account and everything they made (see package
// account). It cannot be undone. A wrong password is 403 and counts toward the sign-in throttle.
func (r *Router) eraseAccount(c *gin.Context) {
	a := r.deps.Auth
	ctx := c.Request.Context()
	userID := c.GetString(ctxUserID)
	var in eraseAccountRequest
	if !BindJSON(c, &in) {
		return
	}
	if len(in.Password) > maxPasswordInput {
		Fail(c, ErrValidation("password is too long."))
		return
	}
	throttleKey, address := "user:"+userID, c.ClientIP()
	if wait := a.Throttle.Reserve(throttleKey, address); wait > 0 {
		Fail(c, ErrRateLimited(int(math.Ceil(wait.Seconds()))))
		return
	}
	fail := func(err *APIError, guess bool) {
		if !guess {
			a.Throttle.Release(throttleKey, address)
		}
		Fail(c, err)
	}
	user, err := a.Accounts.FindByID(ctx, userID)
	if errors.Is(err, auth.ErrUserNotFound) {
		fail(ErrUnauthenticated(), false)
		return
	}
	if err != nil {
		r.deps.Logger.Error("erase account failed", "request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", err))
		fail(ErrInternal(), false)
		return
	}
	if !strings.EqualFold(strings.TrimSpace(in.ConfirmEmail), user.Email) {
		fail(ErrValidation("confirm_email must be the email of this account."), false)
		return
	}
	if user.PasswordHash != "" && !auth.CheckPassword(user.PasswordHash, in.Password) {
		fail(wrongCurrentPassword(), true)
		return
	}
	_, err = r.deps.Account.Erase(ctx, userID)
	r.deps.Sessions.ForgetUser(userID)
	if errors.Is(err, account.ErrNotFound) {
		fail(ErrUnauthenticated(), false)
		return
	}
	if err != nil {
		r.deps.Logger.Error("erase account failed", "request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", err))
		fail(ErrInternal(), false)
		return
	}
	a.Throttle.Success(throttleKey, address)
	c.Status(http.StatusNoContent)
}
