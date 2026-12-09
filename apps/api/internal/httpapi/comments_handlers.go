package httpapi

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"note/api/internal/comments"
)

func (r *Router) registerComments() {
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/notes/:id/comments", Permission: NoteRead, Handler: r.listComments})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/notes/:id/comments", Permission: NoteRead, Handler: r.addComment})
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/notes/:id/comments/:comment_id", Permission: NoteRead, Handler: r.removeComment})
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/notes/:id/people", Permission: NoteRead, Handler: r.notePeople})
}

func (r *Router) commentError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, comments.ErrInvalid):
		Fail(c, ErrValidation("A comment needs 1 to 2000 characters and at most 10 mentions."))
	case errors.Is(err, comments.ErrNotFound):
		Fail(c, ErrNotFound())
	case errors.Is(err, comments.ErrNotAllowed):
		Fail(c, &APIError{Status: http.StatusForbidden, Code: CodeNotOwner, Message: "Only its author or the note's owner can remove a comment."})
	default:
		r.noteError(c, err)
	}
}

func (r *Router) listComments(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	list, err := r.deps.Comments.List(c.Request.Context(), scope, c.Param("id"))
	if err != nil {
		r.commentError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": list})
}

type addCommentRequest struct {
	Body     string   `json:"body"`
	Mentions []string `json:"mentions"`
}

func (r *Router) addComment(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var in addCommentRequest
	if !BindJSON(c, &in) {
		return
	}
	out, err := r.deps.Comments.Add(c.Request.Context(), scope, c.Param("id"), in.Body, in.Mentions)
	if err != nil {
		r.commentError(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

func (r *Router) removeComment(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	if err := r.deps.Comments.Remove(c.Request.Context(), scope, c.Param("id"), c.Param("comment_id")); err != nil {
		r.commentError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (r *Router) notePeople(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	people, err := r.deps.Comments.People(c.Request.Context(), scope, c.Param("id"))
	if err != nil {
		r.commentError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": people})
}
