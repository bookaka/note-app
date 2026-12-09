package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"note/api/internal/oauth"
)

// AgentGrants is what the "connected apps" routes need from the agent sign-in (package oauth).
type AgentGrants interface {
	Grants(ctx context.Context, userID string) ([]oauth.Grant, error)
	Revoke(ctx context.Context, userID, grantID string) error
}

func (r *Router) registerConnections() {
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/me/connections", Permission: Authenticated, Handler: r.listConnections})
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/me/connections/:id", Permission: Authenticated, Handler: r.revokeConnection})
}

type connection struct {
	ID         string     `json:"id"`
	ClientName string     `json:"client_name"`
	Scopes     []string   `json:"scopes"`
	CreatedAt  time.Time  `json:"created_at"`
	LastUsedAt *time.Time `json:"last_used_at"`
}

func (r *Router) listConnections(c *gin.Context) {
	grants, err := r.deps.Agents.Grants(c.Request.Context(), c.GetString(ctxUserID))
	if err != nil {
		r.noteError(c, err)
		return
	}
	out := make([]connection, 0, len(grants))
	for _, g := range grants {
		last := g.LastUsedAt
		if last != nil {
			u := last.UTC()
			last = &u
		}
		out = append(out, connection{ID: g.ID, ClientName: g.ClientName, Scopes: g.Scope, CreatedAt: g.CreatedAt.UTC(), LastUsedAt: last})
	}
	c.JSON(http.StatusOK, gin.H{"items": out})
}

func (r *Router) revokeConnection(c *gin.Context) {
	err := r.deps.Agents.Revoke(c.Request.Context(), c.GetString(ctxUserID), c.Param("id"))
	if err != nil && !errors.Is(err, oauth.ErrNotFound) {
		r.noteError(c, err)
		return
	}
	// another person's or an unknown grant answers like one already ended
	c.Status(http.StatusNoContent)
}
