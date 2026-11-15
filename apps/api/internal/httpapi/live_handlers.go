package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

// LiveGateway serves the live WebSocket.
type LiveGateway interface {
	Serve(w http.ResponseWriter, r *http.Request, addr string)
}

func (r *Router) registerLive() {
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/live", Permission: Socket, Handler: func(c *gin.Context) {
		// c.ClientIP honours only the configured trusted proxies.
		r.deps.Live.Serve(c.Writer, c.Request, c.ClientIP())
	}})
}
