// Package httpapi holds the Gin engine, the route helper, the middleware chain and the handlers.
package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	apidoc "note/api/api"
	"note/api/internal/account"
	"note/api/internal/ai"
	"note/api/internal/attachments"
	"note/api/internal/auth"
	"note/api/internal/bodysync"
	"note/api/internal/comments"
	"note/api/internal/diagnostics"
	"note/api/internal/folders"
	"note/api/internal/lifecycle"
	"note/api/internal/links"
	"note/api/internal/notes"
	"note/api/internal/notices"
	"note/api/internal/recall"
	"note/api/internal/shares"
	"note/api/internal/teams"
	"note/api/internal/useritems"
)

// Pinger is the part of the database pool the health check needs.
type Pinger interface {
	Ping(ctx context.Context) error
}

// SessionCache tells whether a session is alive and is told when one ends (auth.AliveCache).
type SessionCache interface {
	// Alive returns the user of a live session, apperr.ErrNoSession for one that is not alive,
	// or another error for a failure.
	Alive(ctx context.Context, sessionID string) (userID string, err error)
	// Forget and ForgetUser drop what is remembered about a session (or every session of a user)
	// that this server just ended, so its next request is refused at once.
	Forget(sessionID string)
	ForgetUser(userID string)
}

// Deps is everything the HTTP layer needs from outside.
type Deps struct {
	DB Pinger
	// Tokens verifies access tokens (signature, issuer, expiry); Sessions then checks that the
	// token's session is still alive. Both are required for any route that is not public.
	Tokens             *auth.Tokens
	Sessions           SessionCache
	Logger             *slog.Logger
	ServerVersion      string
	MinAppVersion      string    // empty = no minimum
	CORSAllowedOrigins []string  // empty = no browser origin allowed
	TrustedProxies     []string  // empty = trust no forwarding header
	Auth               *AuthDeps // nil = the sign-in routes are not mounted (tests of the core only)
	Notes              *notes.Service
	Body               *bodysync.Service    // nil = the body routes are not mounted
	Live               LiveGateway          // nil = no live socket
	Lifecycle          *lifecycle.Service   // nil = delete, restore and delete now are not mounted
	Notices            *notices.Service     // nil = the notice routes are not mounted
	Folders            *folders.Service     // nil = the folder routes are not mounted
	Teams              *teams.Service       // nil = the team and invitation routes are not mounted
	Shares             *shares.Service      // nil = the share routes are not mounted
	Attachments        *attachments.Service // nil = the attachment routes are not mounted
	AI                 *ai.Service          // nil = the AI routes are not mounted
	Recall             *recall.Searcher     // nil = "ask your notes" is not mounted (no embedding service)
	Comments           *comments.Service    // nil = the comment routes are not mounted (P11)
	UserItems          *useritems.Service   // nil = the personal item routes are not mounted (P12)
	Agents             AgentGrants          // nil = the connected-apps routes are not mounted
	Push               PushService          // nil = the Web Push routes are not mounted
	Links              *links.Service       // nil = the note link routes are not mounted
	Diagnostics        *diagnostics.Service // nil = the error report route is not mounted
	Account            *account.Service     // nil = erasing one's own account is not mounted
	TeamLimits         TeamLimiters         // rate limiters of the team routes; zero = the defaults
	Signup             SignupService        // nil = no email links: sign-up and password reset are not mounted
	SignupLimits       SignupLimiters       // rate limiters of those routes; zero = the defaults
	Phones             PhoneService         // nil = the phone push routes are not mounted
}

// Router wraps the Gin engine. Routes are added only through Register.
type Router struct {
	deps       Deps
	engine     *gin.Engine
	registered []Registered
	// refreshLimiter limits POST /v1/auth/refresh per address (AuthDeps.RefreshLimiter or the default).
	refreshLimiter *auth.Limiter
	// linkLimiter limits how often one address opens note links.
	linkLimiter *auth.Limiter
	// reportLimiter limits how many error reports one person sends.
	reportLimiter *auth.Limiter
	teamLimits    TeamLimiters
	signupLimits  SignupLimiters
}

// NewRouter builds the engine with the global middleware chain and the meta routes.
func NewRouter(deps Deps) *Router {
	gin.SetMode(gin.ReleaseMode)
	engine := gin.New()
	engine.HandleMethodNotAllowed = true
	if err := engine.SetTrustedProxies(deps.TrustedProxies); err != nil { // nil: trust none
		// Gin would fall back to trusting every proxy, which would let a client forge its address.
		panic("httpapi: invalid trusted proxies: " + err.Error())
	}

	r := &Router{deps: deps, engine: engine, teamLimits: deps.TeamLimits, signupLimits: deps.SignupLimits}
	// Order matters: the logger wraps the recover step so a panicking request is still logged.
	engine.Use(requestID(), r.logRequests(), r.recoverPanics(), r.cors(), r.VersionGate())
	engine.NoRoute(func(c *gin.Context) { Fail(c, ErrNotFound()) })
	engine.NoMethod(func(c *gin.Context) {
		c.Header("Allow", allowedMethods(engine, c.Request.URL.Path))
		Fail(c, &APIError{Status: http.StatusMethodNotAllowed, Code: CodeValidationFailed, Message: "Method not allowed."})
	})

	r.Register(Spec{Method: http.MethodGet, Path: "/health", Permission: Public, Handler: r.health})
	r.Register(Spec{Method: http.MethodGet, Path: "/version", Permission: Public, Handler: r.version})
	r.Register(Spec{Method: http.MethodGet, Path: "/openapi.yaml", Permission: Public, Handler: openAPI})
	if deps.Auth != nil {
		r.registerAuth()
	}
	if deps.Notes != nil {
		r.registerNotes()
	}
	if deps.Body != nil {
		r.registerBody()
		r.registerVersions()
	}
	if deps.Live != nil {
		r.registerLive()
	}
	if deps.Lifecycle != nil {
		r.registerLifecycle()
	}
	if deps.Notices != nil {
		r.registerNotices()
	}
	if deps.Folders != nil {
		r.registerFolders()
		r.registerFolderLifecycle()
	}
	if deps.Teams != nil {
		r.registerTeams()
	}
	if deps.Shares != nil {
		r.registerShares()
	}
	if deps.Attachments != nil {
		r.registerAttachments()
	}
	if deps.AI != nil {
		r.registerAI()
	}
	if deps.Recall != nil {
		r.registerRecall()
	}
	if deps.Comments != nil {
		r.registerComments()
	}
	if deps.Agents != nil {
		r.registerConnections()
	}
	if deps.UserItems != nil {
		r.registerUserItems()
	}
	if deps.Push != nil {
		r.registerPush()
	}
	if deps.Phones != nil {
		r.registerPhones()
	}
	if deps.Links != nil && deps.Notes != nil {
		r.registerLinks()
	}
	if deps.Diagnostics != nil {
		r.registerDiagnostics()
	}
	if deps.Account != nil && deps.Auth != nil {
		r.registerAccount()
	}
	return r
}

// Handler is the http.Handler to serve.
func (r *Router) Handler() http.Handler { return r.engine }

// NewHandler builds the router and returns its handler.
func NewHandler(deps Deps) http.Handler { return NewRouter(deps).Handler() }

// health answers ready only when the database answers. The reply never carries a driver error.
func (r *Router) health(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
	defer cancel()
	if err := r.deps.DB.Ping(ctx); err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"status": "unavailable"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ready"})
}

func (r *Router) version(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"server_version":     r.deps.ServerVersion,
		"min_client_version": r.deps.MinAppVersion,
	})
}

func openAPI(c *gin.Context) {
	c.Data(http.StatusOK, "application/yaml", apidoc.OpenAPI)
}

// allowedMethods lists the methods registered for the exact path, for the Allow header of a 405.
func allowedMethods(engine *gin.Engine, path string) string {
	var methods []string
	for _, route := range engine.Routes() {
		if route.Path == path {
			methods = append(methods, route.Method)
		}
	}
	sort.Strings(methods)
	return strings.Join(methods, ", ")
}
