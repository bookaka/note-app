package httpapi

import (
	"errors"
	"math"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"note/api/internal/auth"
	"note/api/internal/diagnostics"
)

// reportsPerHour is how many reports one person may send an hour.
const reportsPerHour = 10

func (r *Router) registerDiagnostics() {
	if r.reportLimiter == nil {
		r.reportLimiter = auth.NewLimiter(time.Now, reportsPerHour, time.Hour)
	}
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/diagnostics", Permission: Authenticated, Handler: r.sendDiagnostics, BodyLimit: 96 << 10})
}

type diagnosticsRequest struct {
	App      string `json:"app"`
	Platform string `json:"platform"`
	Report   string `json:"report"`
}

func (r *Router) sendDiagnostics(c *gin.Context) {
	var in diagnosticsRequest
	if !BindJSON(c, &in) {
		return
	}
	user := c.GetString(ctxUserID)
	if wait := r.reportLimiter.Allow("report|" + user); wait > 0 {
		Fail(c, ErrRateLimited(int(math.Ceil(wait.Seconds()))))
		return
	}
	err := r.deps.Diagnostics.Save(c.Request.Context(), user, diagnostics.Report{App: in.App, Platform: in.Platform, Text: in.Report})
	switch {
	case errors.Is(err, diagnostics.ErrInvalid):
		Fail(c, ErrValidation("The report is empty, too long, or has no known platform."))
	case err != nil:
		r.noteError(c, err)
	default:
		c.Status(http.StatusNoContent)
	}
}
