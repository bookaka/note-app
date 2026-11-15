package httpapi

import (
	"encoding/base64"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"note/api/internal/bodysync"
	"note/api/internal/lifecycle"
	"note/api/internal/permission"
)

// updatePushBodyLimit allows the contract's largest base64 update (8 MiB of characters) plus a
// reference and JSON framing. The decoded update is then held to bodysync.MaxUpdateBytes.
const updatePushBodyLimit = 8<<20 + 4096

func (r *Router) registerBody() {
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/notes/:id/doc", Permission: NoteRead, Handler: r.getNoteDoc})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/notes/:id/updates", Permission: NoteWrite, Handler: r.pushNoteUpdate, BodyLimit: updatePushBodyLimit})
}

type docState struct {
	Snapshot *string  `json:"snapshot"`
	Updates  []string `json:"updates"`
	Head     int64    `json:"head"`
}

func (r *Router) getNoteDoc(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	st, err := r.deps.Body.Read(c.Request.Context(), scope, c.Param("id"))
	if err != nil {
		r.noteError(c, err)
		return
	}
	out := docState{Updates: make([]string, 0, len(st.Updates)), Head: st.Head}
	if st.Snapshot != nil {
		s := base64.StdEncoding.EncodeToString(st.Snapshot)
		out.Snapshot = &s
	}
	for _, u := range st.Updates {
		out.Updates = append(out.Updates, base64.StdEncoding.EncodeToString(u))
	}
	c.JSON(http.StatusOK, out)
}

type updatePushRequest struct {
	Update *string `json:"update"`
	Ref    string  `json:"ref"`
}

func (r *Router) pushNoteUpdate(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var in updatePushRequest
	if !BindJSON(c, &in) {
		return
	}
	if in.Update == nil {
		Fail(c, ErrValidation("update is required."))
		return
	}
	if base64.StdEncoding.DecodedLen(len(*in.Update)) > bodysync.MaxUpdateBytes+3 {
		Fail(c, &APIError{Status: http.StatusRequestEntityTooLarge, Code: CodePayloadTooLarge, Message: "The update is too large."})
		return
	}
	update, err := base64.StdEncoding.DecodeString(*in.Update)
	if err != nil {
		Fail(c, ErrValidation("update must be base64."))
		return
	}
	r.appendUpdate(c, scope, update, in.Ref, true)
}

func (r *Router) appendUpdate(c *gin.Context, scope permission.Scope, update []byte, ref string, mayRecover bool) {
	res, err := r.deps.Body.Append(c.Request.Context(), scope, c.Param("id"), update, ref, "")
	if errors.Is(err, permission.ErrDeleted) && mayRecover {
		r.recovered(c, scope, lifecycle.Edit{Update: update, Ref: ref}, func() { r.appendUpdate(c, scope, update, ref, false) })
		return
	}
	if err != nil {
		r.bodyError(c, scope, err, update, ref)
		return
	}
	c.JSON(http.StatusOK, gin.H{"head": res.Head})
}

// bodyError maps a body service error to the contract's codes.
func (r *Router) bodyError(c *gin.Context, scope permission.Scope, err error, update []byte, ref string) {
	switch {
	case errors.Is(err, bodysync.ErrInvalidUpdate):
		Fail(c, ErrValidation("The update is not a valid Yjs update, or ref is not valid."))
	case errors.Is(err, bodysync.ErrTooLarge):
		Fail(c, &APIError{Status: http.StatusRequestEntityTooLarge, Code: CodePayloadTooLarge, Message: "The update or the note is over the size limit."})
	default:
		r.noteError(c, err)
	}
}
