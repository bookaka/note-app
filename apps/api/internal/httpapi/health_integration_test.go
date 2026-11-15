//go:build integration

package httpapi_test

import (
	"net/http"
	"testing"

	"note/api/internal/apitest"
	"note/api/internal/httpapi"
	"note/api/internal/logx"
	"note/api/internal/testdb"

	"io"
	"log/slog"
)

func TestHealthWithARealDatabase(t *testing.T) {
	pool := testdb.New(t)
	handler := httpapi.NewHandler(httpapi.Deps{DB: pool, Logger: logx.New(io.Discard, slog.LevelError), ServerVersion: "test"})
	c := apitest.New(t, handler)

	if resp := c.Do(http.MethodGet, "/health", nil); resp.Status != http.StatusOK {
		t.Fatalf("with a live database: %d %s", resp.Status, resp.Body)
	}
	pool.Close() // the database is now unreachable from this pool
	if resp := c.Do(http.MethodGet, "/health", nil); resp.Status != http.StatusServiceUnavailable {
		t.Fatalf("with a closed pool: %d %s", resp.Status, resp.Body)
	}
}
