package httpapi

import (
	"context"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"note/api/internal/push"
)

// PushService is what the Web Push routes need (package push).
type PushService interface {
	PublicKey() string
	Save(ctx context.Context, userID string, s push.Subscription) error
	Remove(ctx context.Context, userID, endpoint string) error
}

func (r *Router) registerPush() {
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/push", Permission: Authenticated, Handler: r.pushInfo})
	r.Register(Spec{Method: http.MethodPut, Path: "/v1/push/subscription", Permission: Authenticated, Handler: r.pushSubscribe, BodyLimit: 8 << 10})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/push/unsubscribe", Permission: Authenticated, Handler: r.pushUnsubscribe, BodyLimit: 8 << 10})
}

func (r *Router) pushInfo(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"public_key": r.deps.Push.PublicKey()})
}

type pushSubscribeRequest struct {
	Endpoint string `json:"endpoint"`
	Keys     struct {
		P256dh string `json:"p256dh"`
		Auth   string `json:"auth"`
	} `json:"keys"`
	TimeZone string `json:"time_zone"`
}

func (r *Router) pushSubscribe(c *gin.Context) {
	var in pushSubscribeRequest
	if !BindJSON(c, &in) {
		return
	}
	err := r.deps.Push.Save(c.Request.Context(), c.GetString(ctxUserID), push.Subscription{
		Endpoint: in.Endpoint, P256dh: in.Keys.P256dh, Auth: in.Keys.Auth, TimeZone: in.TimeZone,
	})
	switch {
	case errors.Is(err, push.ErrInvalid):
		Fail(c, ErrValidation("The subscription is not valid."))
	case err != nil:
		r.noteError(c, err)
	default:
		c.Status(http.StatusNoContent)
	}
}

type pushUnsubscribeRequest struct {
	Endpoint string `json:"endpoint"`
}

func (r *Router) pushUnsubscribe(c *gin.Context) {
	var in pushUnsubscribeRequest
	if !BindJSON(c, &in) {
		return
	}
	if err := r.deps.Push.Remove(c.Request.Context(), c.GetString(ctxUserID), in.Endpoint); err != nil {
		r.noteError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
