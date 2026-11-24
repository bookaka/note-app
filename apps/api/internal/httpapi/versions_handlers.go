package httpapi

import (
	"encoding/base64"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
)

func (r *Router) registerVersions() {
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/notes/:id/versions", Permission: NoteRead, Handler: r.listVersions})
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/notes/:id/versions/:version_id", Permission: NoteRead, Handler: r.getVersion})
}

func (r *Router) listVersions(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	list, err := r.deps.Body.ListVersions(c.Request.Context(), scope, c.Param("id"))
	if err != nil {
		r.noteError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": list})
}

func (r *Router) getVersion(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	id, err := strconv.ParseInt(c.Param("version_id"), 10, 64)
	if err != nil || id < 1 {
		Fail(c, ErrNotFound())
		return
	}
	data, err := r.deps.Body.GetVersion(c.Request.Context(), scope, c.Param("id"), id)
	if err != nil {
		r.noteError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"id": id, "state": base64.StdEncoding.EncodeToString(data)})
}
