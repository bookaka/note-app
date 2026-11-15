// Package serve holds the server's shutdown order, shared by main and its tests.
package serve

import (
	"context"
	"errors"
	"net/http"
	"time"
)

// ShutdownTimeout is how long in-flight requests get to finish.
const ShutdownTimeout = 15 * time.Second

// Graceful stops the server: first the live sockets are closed (1001; the HTTP server does not track
// hijacked connections), then the listener stops accepting and in-flight requests may finish
// within timeout. Their transactions commit or roll back as a whole either way.
func Graceful(srv *http.Server, closeSockets func(), timeout time.Duration) error {
	if closeSockets != nil {
		closeSockets()
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
