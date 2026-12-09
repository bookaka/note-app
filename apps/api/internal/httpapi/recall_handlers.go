package httpapi

import (
	"errors"
	"net/http"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"note/api/internal/recall"
)

const recallBodyLimit = 8 << 10

func (r *Router) registerRecall() {
	// Only notes the caller can read are searched (the same rule as the note list); a note in the
	// trash is never found.
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/recall", Permission: Authenticated, Handler: r.recall, BodyLimit: recallBodyLimit})
}

type recallRequest struct {
	Question string `json:"question"`
	// Timezone is an IANA name ("Asia/Ho_Chi_Minh"); words such as "hôm qua" and "tuần trước" count
	// from the person's own midnight. UTC when missing or unknown.
	Timezone string `json:"timezone"`
	Tag      string `json:"tag"`
	Limit    int    `json:"limit"`
}

type recallResponse struct {
	recall.Result
	// When is the time found in the question ("tuần trước"), which narrowed the search; null when none.
	When *recall.Range `json:"when"`
}

func (r *Router) recall(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var req recallRequest
	if !BindJSON(c, &req) {
		return
	}
	if utf8.RuneCountInString(req.Tag) > 100 || req.Limit < 0 || req.Limit > recall.MaxNotes {
		Fail(c, ErrValidation("Check the tag and the number of notes."))
		return
	}
	loc := time.UTC
	if l, err := time.LoadLocation(req.Timezone); err == nil && req.Timezone != "" {
		loc = l
	}
	q := recall.Query{Text: req.Question, Tag: req.Tag, Limit: req.Limit}
	var when *recall.Range
	if rg, found := recall.ParseWhen(req.Question, time.Now().In(loc)); found {
		when = &rg
		q.From, q.To = &rg.From, &rg.To
	}
	res, err := r.deps.Recall.Search(c.Request.Context(), scope, q)
	switch {
	case errors.Is(err, recall.ErrInvalid):
		Fail(c, ErrValidation("Ask a question of 1 to 500 characters."))
	case err != nil:
		r.noteError(c, err)
	default:
		c.JSON(http.StatusOK, recallResponse{Result: res, When: when})
	}
}
