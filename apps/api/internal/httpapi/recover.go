package httpapi

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"note/api/internal/lifecycle"
	"note/api/internal/permission"
)

// recovered answers an edit that reached a deleted note: 409 note_deleted with the id of the
// editor's recovered copy, which holds the edit. retry runs the edit normally once, for the rare
// case that the note was restored in between.
func (r *Router) recovered(c *gin.Context, scope permission.Scope, edit lifecycle.Edit, retry func()) {
	if r.deps.Lifecycle == nil {
		r.noteError(c, permission.ErrDeleted)
		return
	}
	id, err := r.deps.Lifecycle.RecoverEdit(c.Request.Context(), scope, c.Param("id"), edit)
	switch {
	case errors.Is(err, lifecycle.ErrNotDeleted):
		retry()
	case err != nil:
		r.bodyError(c, scope, err, nil, "")
	default:
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeNoteDeleted, RecoveredNoteID: id,
			Message: "The note is deleted. Your edit was saved in a recovered copy."})
	}
}
