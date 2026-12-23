package httpapi

import (
	"context"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"note/api/internal/push"
)

// PhoneService is what the phone push routes need (package push).
type PhoneService interface {
	Save(ctx context.Context, userID, sessionID string, p push.Phone) error
	Remove(ctx context.Context, userID, token string) error
}

func (r *Router) registerPhones() {
	r.Register(Spec{Method: http.MethodPut, Path: "/v1/push/phone", Permission: Authenticated, Handler: r.phoneSave, BodyLimit: 2 << 10})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/push/phone/remove", Permission: Authenticated, Handler: r.phoneRemove, BodyLimit: 2 << 10})
}

type phoneRequest struct {
	Token    string `json:"token"`
	Platform string `json:"platform"`
	Language string `json:"language"`
}

func (r *Router) phoneSave(c *gin.Context) {
	var in phoneRequest
	if !BindJSON(c, &in) {
		return
	}
	err := r.deps.Phones.Save(c.Request.Context(), c.GetString(ctxUserID), c.GetString(ctxSessionID),
		push.Phone{Token: in.Token, Platform: in.Platform, Language: in.Language})
	switch {
	case errors.Is(err, push.ErrInvalid):
		Fail(c, ErrValidation("The phone's push token is not valid."))
	case err != nil:
		r.noteError(c, err)
	default:
		c.Status(http.StatusNoContent)
	}
}

type phoneRemoveRequest struct {
	Token string `json:"token"`
}

func (r *Router) phoneRemove(c *gin.Context) {
	var in phoneRemoveRequest
	if !BindJSON(c, &in) {
		return
	}
	if err := r.deps.Phones.Remove(c.Request.Context(), c.GetString(ctxUserID), in.Token); err != nil {
		r.noteError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
