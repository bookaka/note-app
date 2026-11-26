package httpapi

import (
	"errors"
	"math"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"note/api/internal/auth"
	"note/api/internal/links"
	"note/api/internal/notes"
	"note/api/internal/permission"
)

// linkReadsPerMinute is how many links one address may open a minute.
const linkReadsPerMinute = 60

func (r *Router) registerLinks() {
	if r.linkLimiter == nil {
		r.linkLimiter = auth.NewLimiter(time.Now, linkReadsPerMinute, time.Minute)
	}
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/notes/:id/link", Permission: NoteOwnerOnly, Handler: r.getLink})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/notes/:id/link", Permission: NoteOwnerOnly, Handler: r.createLink})
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/notes/:id/link", Permission: NoteOwnerOnly, Handler: r.deleteLink})
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/public/notes/:token", Permission: Public, Handler: r.openLink})
}

// ownNote checks that the caller owns the note (a note someone shared with them has no link of
// theirs) and returns its id.
func (r *Router) ownNote(c *gin.Context) (string, bool) {
	scope, ok := r.scope(c)
	if !ok {
		return "", false
	}
	n, err := r.deps.Notes.Get(c.Request.Context(), scope, c.Param("id"))
	if err == nil && n.Access != notes.AccessOwner {
		err = permission.ErrNotOwner
	}
	if errors.Is(err, notes.ErrIDUnavailable) {
		Fail(c, ErrNotFound()) // not yours, in the trash or never there: one answer
		return "", false
	}
	if err != nil {
		r.noteError(c, err)
		return "", false
	}
	return n.ID, true
}

func (r *Router) getLink(c *gin.Context) {
	id, ok := r.ownNote(c)
	if !ok {
		return
	}
	l, err := r.deps.Links.Get(c.Request.Context(), id)
	switch {
	case errors.Is(err, links.ErrNotFound):
		Fail(c, ErrNotFound())
	case err != nil:
		r.noteError(c, err)
	default:
		c.JSON(http.StatusOK, l)
	}
}

func (r *Router) createLink(c *gin.Context) {
	id, ok := r.ownNote(c)
	if !ok {
		return
	}
	l, err := r.deps.Links.Create(c.Request.Context(), c.GetString(ctxUserID), id)
	if err != nil {
		r.noteError(c, err)
		return
	}
	c.JSON(http.StatusOK, l)
}

func (r *Router) deleteLink(c *gin.Context) {
	id, ok := r.ownNote(c)
	if !ok {
		return
	}
	if err := r.deps.Links.Delete(c.Request.Context(), id); err != nil {
		r.noteError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// openLink shows a note to whoever has its address. It answers the same 404 for an address that never
// existed, one that was turned off and one whose note is gone, and tells browsers and crawlers to keep
// it to themselves.
func (r *Router) openLink(c *gin.Context) {
	if wait := r.linkLimiter.Allow("link|" + c.ClientIP()); wait > 0 {
		Fail(c, ErrRateLimited(int(math.Ceil(wait.Seconds()))))
		return
	}
	c.Header("Cache-Control", "no-store")
	c.Header("X-Robots-Tag", "noindex, nofollow")
	c.Header("Referrer-Policy", "no-referrer")
	p, err := r.deps.Links.Open(c.Request.Context(), c.Param("token"))
	switch {
	case errors.Is(err, links.ErrNotFound):
		Fail(c, ErrNotFound())
	case err != nil:
		r.noteError(c, err)
	default:
		c.JSON(http.StatusOK, p)
	}
}
