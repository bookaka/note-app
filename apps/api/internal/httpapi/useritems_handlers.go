package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"note/api/internal/useritems"
)

func (r *Router) registerUserItems() {
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/me/items", Permission: Authenticated, Handler: r.listUserItems})
	r.Register(Spec{Method: http.MethodPut, Path: "/v1/me/items/:kind/:item_id", Permission: Authenticated, Handler: r.putUserItem, BodyLimit: 128 << 10})
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/me/items/:kind/:item_id", Permission: Authenticated, Handler: r.deleteUserItem})
}

func (r *Router) userItemError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, useritems.ErrInvalid):
		Fail(c, ErrValidation("The item's kind, id or data is not valid."))
	case errors.Is(err, useritems.ErrBadCursor):
		Fail(c, ErrValidation("The after cursor is not valid."))
	default:
		r.noteError(c, err)
	}
}

func (r *Router) listUserItems(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	after, limit := int64(0), 0
	if v := c.Query("after"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil {
			Fail(c, ErrValidation("The after cursor is not valid."))
			return
		}
		after = n
	}
	if v := c.Query("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > useritems.MaxPage {
			Fail(c, ErrValidation("limit must be 1 to 500."))
			return
		}
		limit = n
	}
	page, err := r.deps.UserItems.List(c.Request.Context(), scope, after, limit)
	if err != nil {
		r.userItemError(c, err)
		return
	}
	c.JSON(http.StatusOK, page)
}

type putUserItemRequest struct {
	Data json.RawMessage `json:"data"`
}

func (r *Router) putUserItem(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var in putUserItemRequest
	if !BindJSON(c, &in) {
		return
	}
	it, err := r.deps.UserItems.Put(c.Request.Context(), scope, c.Param("kind"), c.Param("item_id"), in.Data)
	if err != nil {
		r.userItemError(c, err)
		return
	}
	c.JSON(http.StatusOK, it)
}

func (r *Router) deleteUserItem(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	if err := r.deps.UserItems.Delete(c.Request.Context(), scope, c.Param("kind"), c.Param("item_id")); err != nil {
		r.userItemError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
