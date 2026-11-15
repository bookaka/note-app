package httpapi

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"note/api/internal/notices"
)

func (r *Router) registerNotices() {
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/notices", Permission: Authenticated, Handler: r.listNotices})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/notices/:id/read", Permission: Authenticated, Handler: r.markNoticeRead})
}

func (r *Router) listNotices(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	limit, after, perr := ParsePage(c)
	if perr != nil {
		Fail(c, perr)
		return
	}
	unread := false
	switch c.Query("unread") {
	case "", "false":
	case "true":
		unread = true
	default:
		Fail(c, ErrValidation("unread must be true or false."))
		return
	}
	page, err := r.deps.Notices.List(c.Request.Context(), scope, unread, limit, after)
	if errors.Is(err, notices.ErrBadCursor) {
		Fail(c, ErrValidation("The after cursor is not valid."))
		return
	}
	if err != nil {
		r.noteError(c, err)
		return
	}
	c.JSON(http.StatusOK, page)
}

func (r *Router) markNoticeRead(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	if err := r.deps.Notices.MarkRead(c.Request.Context(), scope, c.Param("id")); err != nil {
		r.noteError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
