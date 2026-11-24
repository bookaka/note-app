package httpapi

import (
	"regexp"
	"sort"
	"strings"

	"github.com/gin-gonic/gin"
)

// Permission is the class a route declares. Every route is registered through Router.Register,
// which requires one, so a route cannot be added without saying who may call it. A test walks
// the engine's routes and fails for any that did not come through the helper.
type Permission string

const (
	// Public routes need no sign-in (health, version, login, the Google callback).
	Public Permission = "public"
	// Authenticated routes need a valid bearer session.
	Authenticated Permission = "authenticated"
	// NoteRead, NoteWrite and NoteOwnerOnly need a session AND are checked per note by the
	// permission module before any note data is touched (task T17).
	NoteRead      Permission = "note_read"
	NoteWrite     Permission = "note_write"
	NoteOwnerOnly Permission = "note_owner_only"
	// FolderRead, FolderWrite and FolderOwnerOnly are the same for one folder: a session, then the
	// permission module's folder check (AuthorizeFolder) before any folder data is touched.
	FolderRead      Permission = "folder_read"
	FolderWrite     Permission = "folder_write"
	FolderOwnerOnly Permission = "folder_owner_only"
	// TeamMember and TeamOwnerOnly need a session AND are checked per team by the permission
	// module (AuthorizeTeam) before any team data is touched; a non-member gets the same answer as
	// for a team that does not exist.
	TeamMember    Permission = "team_member"
	TeamOwnerOnly Permission = "team_owner_only"
	// Socket is the live WebSocket: the upgrade request carries no token, the socket authenticates
	// in its first frame (api/live-protocol.md), and the route is not part of openapi.yaml.
	Socket Permission = "socket"
)

// Spec describes one route.
type Spec struct {
	Method     string
	Path       string // Gin syntax, for example /v1/notes/:id
	Permission Permission
	Handler    gin.HandlerFunc
	BodyLimit  int64 // bytes; 0 means the default of 1 MiB
}

// Registered is a route recorded by the helper.
type Registered struct {
	Method     string
	Path       string
	Permission Permission
}

// Register adds a route. Public routes run only the global middleware; every other class runs
// authentication first.
func (r *Router) Register(spec Spec) {
	if spec.Permission == "" || spec.Handler == nil {
		panic("httpapi: a route needs a permission class and a handler: " + spec.Method + " " + spec.Path)
	}
	limit := spec.BodyLimit
	if limit == 0 {
		limit = maxBodyBytes
	}
	handlers := []gin.HandlerFunc{limitBody(limit)}
	if spec.Permission != Public || strings.HasPrefix(spec.Path, "/v1/auth/") {
		// Answers that carry credentials, account data or sign-in errors must not be cached.
		handlers = append(handlers, noStore())
	}
	if spec.Permission != Public && spec.Permission != Socket {
		if r.deps.Tokens == nil || r.deps.Sessions == nil {
			panic("httpapi: a signed-in route needs Deps.Tokens and Deps.Sessions: " + spec.Method + " " + spec.Path)
		}
		handlers = append(handlers, r.authn())
	}
	handlers = append(handlers, spec.Handler)
	r.engine.Handle(spec.Method, spec.Path, handlers...)
	r.registered = append(r.registered, Registered{Method: spec.Method, Path: spec.Path, Permission: spec.Permission})
}

// Registered returns the routes added through Register.
func (r *Router) Registered() []Registered { return append([]Registered(nil), r.registered...) }

// Unregistered lists routes that exist in the engine but did not come through Register.
func (r *Router) Unregistered() []string {
	known := map[string]bool{}
	for _, reg := range r.registered {
		known[reg.Method+" "+reg.Path] = true
	}
	var rogue []string
	for _, route := range r.engine.Routes() {
		if !known[route.Method+" "+route.Path] {
			rogue = append(rogue, route.Method+" "+route.Path)
		}
	}
	sort.Strings(rogue)
	return rogue
}

var ginParam = regexp.MustCompile(`:([A-Za-z_][A-Za-z0-9_]*)`)

// toOpenAPIPath turns /v1/notes/:id into /v1/notes/{id}.
func toOpenAPIPath(path string) string { return ginParam.ReplaceAllString(path, "{$1}") }

// pendingOperations are contract operations that no task has built yet. The list shrinks as tasks
// land and must be empty when the run is verified (T32).
var pendingOperations = []string{}
