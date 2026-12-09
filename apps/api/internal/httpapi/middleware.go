package httpapi

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"note/api/internal/apperr"
	"note/api/internal/clientversion"
)

// requestID gives every request a fresh id. An id sent by the client is ignored: it could carry
// line breaks or forged values into the logs.
func requestID() gin.HandlerFunc {
	return func(c *gin.Context) {
		b := make([]byte, 8)
		_, _ = rand.Read(b)
		id := hex.EncodeToString(b)
		c.Set(ctxRequestID, id)
		c.Header(headerRequestID, id)
		c.Next()
	}
}

// recoverPanics turns a panic into a 500 in the standard shape. The panic value and stack are not
// returned and not logged: they can contain request data.
func (r *Router) recoverPanics() gin.HandlerFunc {
	return func(c *gin.Context) {
		defer func() {
			p := recover()
			if p == nil {
				return
			}
			if p == http.ErrAbortHandler {
				panic(p) // the standard library's way to abort a response; let the server handle it
			}
			r.deps.Logger.Error("handler panicked",
				"request_id", c.GetString(ctxRequestID), "route", routeOf(c), "panic_type", fmt.Sprintf("%T", p))
			if c.Writer.Written() {
				c.Abort() // the response already started: do not append an error to it
				return
			}
			Fail(c, ErrInternal())
		}()
		c.Next()
	}
}

func routeOf(c *gin.Context) string {
	if p := c.FullPath(); p != "" {
		return p
	}
	return "unmatched"
}

// logRequests writes one line per request: method, route template, status, duration, request id
// and user id. Never the query string, headers, cookies or bodies.
func (r *Router) logRequests() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		attrs := []any{
			"method", c.Request.Method, "route", routeOf(c), "status", c.Writer.Status(),
			"duration_ms", time.Since(start).Milliseconds(), "request_id", c.GetString(ctxRequestID),
		}
		if uid := c.GetString(ctxUserID); uid != "" {
			attrs = append(attrs, "user_id", uid)
		}
		r.deps.Logger.Info("request", attrs...)
	}
}

const corsAllowHeaders = "Authorization, Content-Type, Idempotency-Key, X-Client-Version, X-Client-Platform"

// cors allows browser calls only from origins in the allow-list. It never allows credentials: the
// token travels in the Authorization header.
func (r *Router) cors() gin.HandlerFunc {
	return func(c *gin.Context) {
		origin := c.GetHeader("Origin")
		allowed := origin != "" && slices.Contains(r.deps.CORSAllowedOrigins, origin)
		preflight := c.Request.Method == http.MethodOptions && c.GetHeader("Access-Control-Request-Method") != ""
		if preflight {
			if !allowed {
				Fail(c, &APIError{Status: http.StatusForbidden, Code: CodeForbiddenOrMissing, Message: "Origin not allowed."})
				return
			}
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			c.Header("Access-Control-Allow-Headers", corsAllowHeaders)
			c.Header("Access-Control-Max-Age", "600")
			c.Header("Vary", "Origin")
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		if len(r.deps.CORSAllowedOrigins) > 0 {
			c.Header("Vary", "Origin")
		}
		if allowed {
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Access-Control-Expose-Headers", "X-Request-Id, Retry-After")
		}
		c.Next()
	}
}

// limitBody caps the request body; reading past the cap makes BindJSON answer 413.
func limitBody(max int64) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, max)
		c.Next()
	}
}

// BindJSON reads the JSON body into v. It answers the request itself and returns false on failure.
func BindJSON(c *gin.Context, v any) bool {
	if err := c.ShouldBindJSON(v); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			Fail(c, &APIError{Status: http.StatusRequestEntityTooLarge, Code: CodePayloadTooLarge, Message: "The request is too large."})
			return false
		}
		Fail(c, ErrValidation("The request body is not valid."))
		return false
	}
	return true
}

// maxBearerLen is the longest bearer token read. An access token (JWT with two uuids) is about
// 300 characters; anything far longer is refused before it is parsed.
const maxBearerLen = 1024

// authn requires a valid access token in the Authorization header: an HS256 JWT signed with the
// server key, issued by this server and not expired, whose session (sid) is still alive and
// belongs to the token's user (sub). It records the user and the session for the handlers; the
// token itself is not kept. A token in the query string or in a cookie is never read. Old opaque
// tokens ("ns_") and refresh tokens are no JWT and are refused before any lookup.
func (r *Router) authn() gin.HandlerFunc {
	return func(c *gin.Context) {
		scheme, token, ok := strings.Cut(c.GetHeader("Authorization"), " ")
		if !ok || !strings.EqualFold(scheme, "Bearer") || token == "" || len(token) > maxBearerLen {
			Fail(c, ErrUnauthenticated())
			return
		}
		claims, err := r.deps.Tokens.Verify(token)
		if err != nil {
			Fail(c, ErrUnauthenticated())
			return
		}
		userID, err := r.deps.Sessions.Alive(c.Request.Context(), claims.SessionID)
		if err != nil && !errors.Is(err, apperr.ErrNoSession) {
			// A database failure is not "sign in again": the client would drop a valid session.
			r.deps.Logger.Error("session lookup failed",
				"request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", err))
			Fail(c, ErrInternal())
			return
		}
		if err != nil || userID == "" || userID != claims.UserID {
			Fail(c, ErrUnauthenticated())
			return
		}
		c.Set(ctxUserID, userID)
		c.Set(ctxSessionID, claims.SessionID)
		c.Next()
	}
}

// exemptFromVersionGate are /v1 routes that cannot send client headers: one opened by a browser,
// and the live socket.
var exemptFromVersionGate = map[string]bool{
	"/v1/auth/google/callback": true,
	"/v1/live":                 true, // the socket sends its version in the auth frame and is closed with 4426
}

// VersionGate refuses clients older than the configured minimum on network routes (/v1). Health,
// version and the contract stay reachable so an old client can still be told to update.
func (r *Router) VersionGate() gin.HandlerFunc {
	return func(c *gin.Context) {
		min := r.deps.MinAppVersion
		path := c.Request.URL.Path
		if min == "" || !strings.HasPrefix(path, "/v1/") || exemptFromVersionGate[path] {
			c.Next()
			return
		}
		got := c.GetHeader("X-Client-Version")
		if got == "" {
			Fail(c, upgradeRequired(min))
			return
		}
		older, valid := clientversion.Older(got, min)
		if !valid {
			Fail(c, ErrValidation("X-Client-Version must look like 1.2.3."))
			return
		}
		if older {
			Fail(c, upgradeRequired(min))
			return
		}
		c.Next()
	}
}

func upgradeRequired(min string) *APIError {
	return &APIError{Status: http.StatusUpgradeRequired, Code: CodeUpgradeRequired, MinVersion: min,
		Message: "Please update the app."}
}

// ParsePage reads the shared list parameters: limit (default 50, 1 to 200) and the opaque after.
func ParsePage(c *gin.Context) (limit int, after string, err *APIError) {
	limit = 50
	if raw := c.Query("limit"); raw != "" {
		n, convErr := strconv.Atoi(raw)
		if convErr != nil || n < 1 || n > 200 {
			return 0, "", ErrValidation("limit must be a whole number from 1 to 200.")
		}
		limit = n
	}
	after = c.Query("after")
	if len(after) > 200 {
		return 0, "", ErrValidation("after is too long.")
	}
	return limit, after, nil
}

// noStore marks a response as not cacheable.
func noStore() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.Next()
	}
}
