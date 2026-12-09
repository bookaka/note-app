package httpapi

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"note/api/internal/permission"
	"note/api/internal/shares"
)

// CodeShareUnavailable: the recipient is the owner, or the two are not both members of the team.
const CodeShareUnavailable = "share_unavailable"

func (r *Router) registerShares() {
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/notes/:id/shares", Permission: NoteOwnerOnly, Handler: r.listShares})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/notes/:id/shares", Permission: NoteOwnerOnly, Handler: r.addShare})
	// The owner revokes, or the recipient leaves the note (their own user id): NoteRead.
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/notes/:id/shares/:user_id", Permission: NoteRead, Handler: r.removeShare})
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/teams/:id/members/:user_id/shares", Permission: TeamMember, Handler: r.previewShares})
}

func (r *Router) shareError(c *gin.Context, err error) {
	if errors.Is(err, shares.ErrUnavailable) {
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeShareUnavailable, Message: "That person cannot get this note through that team."})
		return
	}
	r.noteError(c, err)
}

func (r *Router) listShares(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	list, err := r.deps.Shares.List(c.Request.Context(), scope, c.Param("id"))
	if err != nil {
		r.shareError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": list})
}

type addShareRequest struct {
	UserID string `json:"user_id"`
	TeamID string `json:"team_id"`
}

func (r *Router) addShare(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var req addShareRequest
	if !BindJSON(c, &req) {
		return
	}
	sh, created, err := r.deps.Shares.Add(c.Request.Context(), scope, c.Param("id"), req.UserID, req.TeamID)
	if err != nil {
		r.shareError(c, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	c.JSON(status, sh)
}

func (r *Router) removeShare(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	if err := r.deps.Shares.Remove(c.Request.Context(), scope, c.Param("id"), c.Param("user_id")); err != nil {
		r.shareError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (r *Router) previewShares(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	list, err := r.deps.Shares.Preview(c.Request.Context(), scope, c.Param("id"), c.Param("user_id"))
	if errors.Is(err, permission.ErrNotOwner) || errors.Is(err, permission.ErrForbiddenOrMissing) {
		r.teamError(c, err)
		return
	}
	if err != nil {
		r.shareError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": list})
}
