package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgconn"

	"note/api/internal/folders"
	"note/api/internal/lifecycle"
	"note/api/internal/notes"
	"note/api/internal/permission"
)

func (r *Router) registerNotes() {
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/notes", Permission: Authenticated, Handler: r.createNote})
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/notes", Permission: Authenticated, Handler: r.listNotes})
	r.Register(Spec{Method: http.MethodPatch, Path: "/v1/notes/:id", Permission: NoteWrite, Handler: r.patchNote})
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/changes", Permission: Authenticated, Handler: r.listChanges})
}

var idempotencyKeyShape = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// idempotencyKey reads the optional Idempotency-Key header. It answers the request itself and
// returns false when the key is malformed.
func idempotencyKey(c *gin.Context) (string, bool) {
	key := c.GetHeader("Idempotency-Key")
	if key != "" && !idempotencyKeyShape.MatchString(key) {
		Fail(c, ErrValidation("The Idempotency-Key must be 1 to 64 letters, digits, - or _."))
		return "", false
	}
	return key, true
}

func (r *Router) scope(c *gin.Context) (permission.Scope, bool) {
	s, err := permission.ScopeFor(c.GetString(ctxUserID))
	if err != nil {
		Fail(c, ErrUnauthenticated())
		return permission.Scope{}, false
	}
	return s, true
}

// noteError maps a service error to the contract's error codes. Anything unexpected is logged by
// type only and answered with a plain 500.
func (r *Router) noteError(c *gin.Context, err error) {
	var pgErr *pgconn.PgError
	switch {
	case errors.Is(err, permission.ErrForbiddenOrMissing):
		Fail(c, ErrNotFound())
	case errors.Is(err, permission.ErrNotOwner):
		Fail(c, &APIError{Status: http.StatusForbidden, Code: CodeNotOwner, Message: "Only the note's owner can do this."})
	case errors.Is(err, permission.ErrDeleted):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeNoteDeleted, Message: "The note is deleted."})
	case errors.Is(err, permission.ErrPurged):
		Fail(c, &APIError{Status: http.StatusGone, Code: CodeNotePurged, Message: "The note was deleted for good."})
	case errors.Is(err, notes.ErrIDUnavailable):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeIDUnavailable, Message: "That id cannot be used."})
	case errors.Is(err, notes.ErrAlreadyExists):
		Fail(c, ErrConflict("A note with that id already exists."))
	case errors.Is(err, notes.ErrIdempotencyMismatch):
		Fail(c, &APIError{Status: http.StatusUnprocessableEntity, Code: CodeIdempotencyMismatch, Message: "That Idempotency-Key was used for a different request."})
	case errors.Is(err, notes.ErrInvalid):
		Fail(c, ErrValidation(notes.Message(err)))
	case errors.Is(err, notes.ErrBadCursor), errors.Is(err, folders.ErrBadCursor):
		Fail(c, ErrValidation("The after cursor is not valid."))
	case errors.Is(err, folders.ErrUnavailable):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeFolderUnavailable, Message: "That folder is not available."})
	case errors.Is(err, folders.ErrCycle):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeFolderCycle, Message: "A folder cannot go inside itself or one of its subfolders."})
	case errors.Is(err, folders.ErrIDUnavailable):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeIDUnavailable, Message: "That id cannot be used."})
	case errors.Is(err, folders.ErrAlreadyExists):
		Fail(c, ErrConflict("A folder with that id already exists."))
	case errors.Is(err, folders.ErrInvalid):
		Fail(c, ErrValidation(folders.Message(err)))
	default:
		attrs := []any{"request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", err)}
		if errors.As(err, &pgErr) {
			// 55P03 lock timeout and 40P01 deadlock are "try again" conditions; the code is logged.
			attrs = append(attrs, "pg_code", pgErr.Code)
		}
		r.deps.Logger.Error("notes request failed", attrs...)
		Fail(c, ErrInternal())
	}
}

type createNoteRequest struct {
	ID       string          `json:"id"`
	Title    *string         `json:"title"`
	FolderID *string         `json:"folder_id"`
	Tags     *[]string       `json:"tags"`
	Folder   json.RawMessage `json:"folder"` // the old folder text: refused
}

// refuseFolderText answers 400 when a client still sends the folder text (notes point at folders
// by folder_id now) and returns false.
func refuseFolderText(c *gin.Context, raw json.RawMessage) bool {
	if len(raw) > 0 && string(raw) != "null" {
		Fail(c, ErrValidation("folder is no longer accepted; send folder_id."))
		return false
	}
	return true
}

// optionalID is a JSON field that may be absent (Set false), null (Set, Value nil) or an id.
type optionalID struct {
	Set   bool
	Value *string
}

func (o *optionalID) UnmarshalJSON(raw []byte) error {
	o.Set = true
	if string(raw) == "null" {
		o.Value = nil
		return nil
	}
	var v string
	if err := json.Unmarshal(raw, &v); err != nil {
		return err
	}
	o.Value = &v
	return nil
}

func (r *Router) createNote(c *gin.Context) {
	key, ok := idempotencyKey(c)
	if !ok {
		return
	}
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var in createNoteRequest
	if !BindJSON(c, &in) || !refuseFolderText(c, in.Folder) {
		return
	}
	reply, err := r.deps.Notes.Create(c.Request.Context(), scope, key, notes.CreateInput{ID: in.ID, Title: in.Title, FolderID: in.FolderID, Tags: in.Tags})
	if err != nil {
		r.noteError(c, err)
		return
	}
	c.JSON(reply.Status, reply.Result)
}

type patchNoteRequest struct {
	BaseVersion *int64          `json:"base_version"`
	Title       *string         `json:"title"`
	FolderID    optionalID      `json:"folder_id"` // null moves the note to the top level
	Tags        *[]string       `json:"tags"`
	Folder      json.RawMessage `json:"folder"` // the old folder text: refused
}

func (r *Router) patchNote(c *gin.Context) {
	key, ok := idempotencyKey(c)
	if !ok {
		return
	}
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var in patchNoteRequest
	if !BindJSON(c, &in) || !refuseFolderText(c, in.Folder) {
		return
	}
	if in.BaseVersion == nil {
		Fail(c, ErrValidation("base_version is required."))
		return
	}
	patch := notes.PatchInput{BaseVersion: *in.BaseVersion, Title: in.Title, FolderID: in.FolderID.Value,
		ClearFolder: in.FolderID.Set && in.FolderID.Value == nil, Tags: in.Tags}
	r.applyPatch(c, scope, key, patch, true)
}

func (r *Router) applyPatch(c *gin.Context, scope permission.Scope, key string, patch notes.PatchInput, mayRecover bool) {
	reply, err := r.deps.Notes.Patch(c.Request.Context(), scope, c.Param("id"), key, patch)
	if errors.Is(err, permission.ErrDeleted) && mayRecover {
		r.recovered(c, scope, lifecycle.Edit{Patch: &patch}, func() { r.applyPatch(c, scope, key, patch, false) })
		return
	}
	if err != nil {
		r.noteError(c, err)
		return
	}
	c.JSON(reply.Status, reply.Result)
}

func (r *Router) listNotes(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	limit, after, perr := ParsePage(c)
	if perr != nil {
		Fail(c, perr)
		return
	}
	res, err := r.deps.Notes.List(c.Request.Context(), scope, limit, after)
	if err != nil {
		r.noteError(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (r *Router) listChanges(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var cursor int64
	if raw := c.Query("cursor"); raw != "" {
		n, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || n < 0 {
			Fail(c, ErrValidation("cursor must be a whole number, 0 or more."))
			return
		}
		cursor = n
	}
	limit, _, perr := ParsePage(c)
	if perr != nil {
		Fail(c, perr)
		return
	}
	page, err := r.deps.Notes.Changes(c.Request.Context(), scope, cursor, limit)
	if err != nil {
		r.noteError(c, err)
		return
	}
	c.JSON(http.StatusOK, page)
}
