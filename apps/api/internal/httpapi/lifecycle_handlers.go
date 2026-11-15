package httpapi

import (
	"context"
	"net/http"

	"github.com/gin-gonic/gin"

	"note/api/internal/notes"
	"note/api/internal/permission"
)

func (r *Router) registerLifecycle() {
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/notes/:id", Permission: NoteOwnerOnly, Handler: r.lifecycle(
		func(c *gin.Context, scope permission.Scope, id, key string) (notes.Reply, error) {
			return r.deps.Lifecycle.Delete(c.Request.Context(), scope, id, key, deletedWith(c))
		})})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/notes/:id/restore", Permission: NoteOwnerOnly, Handler: r.lifecycle(plain(r.deps.Lifecycle.Restore))})
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/notes/:id/permanent", Permission: NoteOwnerOnly, Handler: r.lifecycle(plain(r.deps.Lifecycle.DeleteNow))})
}

// deletedWith is the optional deleted_with query parameter (present but empty is passed on, and
// refused by the service as not one of the caller's folders).
func deletedWith(c *gin.Context) *string {
	if v, ok := c.GetQuery("deleted_with"); ok {
		return &v
	}
	return nil
}

type lifecycleOp func(c *gin.Context, scope permission.Scope, noteID, key string) (notes.Reply, error)

func plain(op func(ctx context.Context, scope permission.Scope, noteID, key string) (notes.Reply, error)) lifecycleOp {
	return func(c *gin.Context, scope permission.Scope, id, key string) (notes.Reply, error) {
		return op(c.Request.Context(), scope, id, key)
	}
}

func (r *Router) lifecycle(op lifecycleOp) gin.HandlerFunc {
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
		if err != nil {
			r.noteError(c, err)
			return
		}
		if reply.Status == http.StatusNoContent {
			c.Status(http.StatusNoContent)
			return
		}
		c.JSON(reply.Status, reply.Result)
	}
}
