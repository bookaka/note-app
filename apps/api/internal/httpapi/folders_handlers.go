package httpapi

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"note/api/internal/folders"
	"note/api/internal/permission"
)

func (r *Router) registerFolders() {
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/folders", Permission: Authenticated, Handler: r.createFolder})
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/folders", Permission: Authenticated, Handler: r.listFolders})
	r.Register(Spec{Method: http.MethodPatch, Path: "/v1/folders/:id", Permission: FolderWrite, Handler: r.patchFolder})
}

// folderError maps a folder service error. A folder that is itself in the trash is "unavailable"
// (409 folder_unavailable, like a binned folder something is put into); a purged one is gone (404).
// Everything else maps as for notes.
func (r *Router) folderError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, permission.ErrDeleted):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeFolderUnavailable, Message: "The folder is in the trash."})
	case errors.Is(err, permission.ErrPurged):
		Fail(c, ErrNotFound())
	default:
		r.noteError(c, err)
	}
}

type createFolderRequest struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	ParentID *string `json:"parent_id"` // absent or null: a top-level folder
}

func (r *Router) createFolder(c *gin.Context) {
	key, ok := idempotencyKey(c)
	if !ok {
		return
	}
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var in createFolderRequest
	if !BindJSON(c, &in) {
		return
	}
	reply, err := r.deps.Folders.Create(c.Request.Context(), scope, key, folders.CreateInput{ID: in.ID, Name: in.Name, ParentID: in.ParentID})
	if err != nil {
		r.folderError(c, err)
		return
	}
	c.JSON(reply.Status, reply.Result)
}

type patchFolderRequest struct {
	BaseVersion *int64     `json:"base_version"`
	Name        *string    `json:"name"`
	ParentID    optionalID `json:"parent_id"` // null moves the folder to the top level
}

func (r *Router) patchFolder(c *gin.Context) {
	key, ok := idempotencyKey(c)
	if !ok {
		return
	}
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var in patchFolderRequest
	if !BindJSON(c, &in) {
		return
	}
	if in.BaseVersion == nil {
		Fail(c, ErrValidation("base_version is required."))
		return
	}
	patch := folders.PatchInput{BaseVersion: *in.BaseVersion, Name: in.Name, ParentID: in.ParentID.Value,
		ClearParent: in.ParentID.Set && in.ParentID.Value == nil}
	reply, err := r.deps.Folders.Patch(c.Request.Context(), scope, c.Param("id"), key, patch)
	if err != nil {
		r.folderError(c, err)
		return
	}
	c.JSON(reply.Status, reply.Result)
}

func (r *Router) listFolders(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	limit, after, perr := ParsePage(c)
	if perr != nil {
		Fail(c, perr)
		return
	}
	res, err := r.deps.Folders.List(c.Request.Context(), scope, limit, after)
	if err != nil {
		r.folderError(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (r *Router) registerFolderLifecycle() {
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/folders/:id", Permission: FolderOwnerOnly, Handler: r.folderLifecycle(
		func(c *gin.Context, scope permission.Scope, id, key string) (folders.Reply, error) {
			return r.deps.Folders.Delete(c.Request.Context(), scope, id, key, deletedWith(c))
		})})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/folders/:id/restore", Permission: FolderOwnerOnly, Handler: r.folderLifecycle(
		func(c *gin.Context, scope permission.Scope, id, key string) (folders.Reply, error) {
			return r.deps.Folders.Restore(c.Request.Context(), scope, id, key)
		})})
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/folders/:id/permanent", Permission: FolderOwnerOnly, Handler: r.folderLifecycle(
		func(c *gin.Context, scope permission.Scope, id, key string) (folders.Reply, error) {
			return r.deps.Folders.DeleteNow(c.Request.Context(), scope, id, key)
		})})
}

type folderLifecycleOp func(c *gin.Context, scope permission.Scope, folderID, key string) (folders.Reply, error)

// folderLifecycle runs a delete, restore or delete now. A purged folder (or one past its restore
// window) answers 410 folder_purged, like notes.
func (r *Router) folderLifecycle(op folderLifecycleOp) gin.HandlerFunc {
	return func(c *gin.Context) {
		key, ok := idempotencyKey(c)
		if !ok {
			return
		}
		scope, ok := r.scope(c)
		if !ok {
			return
		}
		reply, err := op(c, scope, c.Param("id"), key)
		switch {
		case errors.Is(err, permission.ErrPurged):
			Fail(c, &APIError{Status: http.StatusGone, Code: CodeFolderPurged, Message: "The folder was deleted for good."})
			return
		case err != nil:
			r.folderError(c, err)
			return
		}
		if reply.Status == http.StatusNoContent {
			c.Status(http.StatusNoContent)
			return
		}
		c.JSON(reply.Status, reply.Result)
	}
}
