package auth

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/aarondl/authboss/v3"
	_ "github.com/aarondl/authboss/v3/auth" // registers the "auth" (password sign-in) module
	"github.com/aarondl/authboss/v3/defaults"
	"golang.org/x/crypto/bcrypt"
)

// Authboss is used only for password sign-in (its "auth" module). The recover, confirm, register,
// lock, remember and oauth2 modules are not loaded: there is no sign-up route, no mail flow, and
// the account lockout would let an attacker lock the owner out. Sessions are our own bearer
// tokens, not Authboss cookie sessions.

const (
	maxLoginBody = 8 << 10
	maxEmail     = 320
	maxPassword  = 1024
)

var errBadRequest = errors.New("auth: bad request")

// bearerState is the ClientStateReadWriter that replaces Authboss's cookie session. It never
// signs anyone in: the only page served is the sign-in itself, which needs no current user, and
// every other request is authenticated by the HTTP layer (access token signature and expiry, and
// a live session). It reads nothing (no header, cookie or URL) and writes nothing: the sign-in
// handler creates the session itself and returns the tokens in the response body.
type bearerState struct{}

type clientState map[string]string

func (s clientState) Get(key string) (string, bool) { v, ok := s[key]; return v, ok }

func (bearerState) ReadState(*http.Request) (authboss.ClientState, error) {
	return clientState{}, nil
}

func (bearerState) WriteState(http.ResponseWriter, authboss.ClientState, []authboss.ClientStateEvent) error {
	return nil
}

// bossUser adapts an account to Authboss. dummy marks the stand-in used for unknown identifiers.
type bossUser struct {
	user     *User
	pid      string
	password string
	dummy    bool
}

func (u *bossUser) GetPID() string              { return u.pid }
func (u *bossUser) PutPID(pid string)           { u.pid = pid }
func (u *bossUser) GetPassword() string         { return u.password }
func (u *bossUser) PutPassword(password string) { u.password = password }

// bossStorer loads accounts by email only (a username is no sign-in identifier). For an unknown
// email, or a username, it returns a stand-in account with a hash nobody can match, so Authboss
// still spends a bcrypt comparison, the answer is the wrong-password one, and the reply time does
// not reveal which accounts exist.
type bossStorer struct {
	dir       Accounts
	dummyHash string
}

func (s bossStorer) Load(ctx context.Context, pid string) (authboss.User, error) {
	u, err := s.dir.FindByEmail(ctx, pid)
	if errors.Is(err, ErrUserNotFound) {
		return &bossUser{pid: pid, password: s.dummyHash, dummy: true}, nil
	}
	if err != nil {
		return nil, err
	}
	if u.PasswordHash == "" {
		// A Google-only account: spend the same bcrypt comparison, and never succeed.
		return &bossUser{pid: pid, password: s.dummyHash, dummy: true}, nil
	}
	return &bossUser{user: u, pid: pid, password: u.PasswordHash}, nil
}

func (bossStorer) Save(context.Context, authboss.User) error {
	return errors.New("auth: accounts are changed through the admin commands only")
}

// loginBody is the validated JSON sign-in body.
type loginBody struct{ email, password string }

func (b loginBody) Validate() []error   { return nil }
func (b loginBody) GetPID() string      { return b.email }
func (b loginBody) GetPassword() string { return b.password }

type loginBodyReader struct{}

func (loginBodyReader) Read(page string, r *http.Request) (authboss.Validator, error) {
	if page != "login" {
		return nil, errBadRequest
	}
	raw, err := io.ReadAll(http.MaxBytesReader(nil, r.Body, maxLoginBody))
	_ = r.Body.Close()
	if err != nil {
		return nil, errBadRequest
	}
	var in struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, errBadRequest
	}
	// The email's shape is not checked here: something that is no email (a username) must get the
	// wrong-password answer and count toward the throttle, not a 400 that tells it apart.
	email := strings.TrimSpace(in.Email)
	if email == "" || len(email) > maxEmail || in.Password == "" || len(in.Password) > maxPassword {
		return nil, errBadRequest
	}
	return loginBody{email: email, password: in.Password}, nil
}

type errorBody struct {
	Error struct {
		Code      string `json:"code"`
		Message   string `json:"message"`
		RequestID string `json:"request_id"`
	} `json:"error"`
}

// writeError writes the standard error shape. The request id was set as a response header by the
// HTTP layer before Authboss runs.
func writeError(w http.ResponseWriter, status int, code, message string) {
	var body errorBody
	body.Error.Code, body.Error.Message = code, message
	body.Error.RequestID = w.Header().Get("X-Request-Id")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// jsonResponder turns Authboss's "render a page" calls into JSON. The only page in use is the
// failed login, which always gets the same generic answer.
type jsonResponder struct{}

func (jsonResponder) Respond(w http.ResponseWriter, _ *http.Request, _ int, _ string, data authboss.HTMLData) error {
	if _, failed := data[authboss.DataErr]; failed {
		writeError(w, http.StatusUnauthorized, "unauthenticated", "Invalid credentials.")
		return nil
	}
	writeError(w, http.StatusNotFound, "forbidden_or_missing", "Not found.")
	return nil
}

type jsonRedirector struct{}

func (jsonRedirector) Redirect(w http.ResponseWriter, _ *http.Request, _ authboss.RedirectOptions) error {
	writeError(w, http.StatusNotFound, "forbidden_or_missing", "Not found.")
	return nil
}

// jsonErrors maps handler errors to JSON without echoing details.
type jsonErrors struct{}

func (jsonErrors) Wrap(fn func(w http.ResponseWriter, r *http.Request) error) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		err := fn(w, r)
		if err == nil {
			return
		}
		if errors.Is(err, errBadRequest) {
			writeError(w, http.StatusBadRequest, "validation_failed", "The request is not valid.")
			return
		}
		writeError(w, http.StatusInternalServerError, "internal", "Something went wrong.")
	})
}

type discardLogger struct{}

func (discardLogger) Info(string)  {}
func (discardLogger) Error(string) {}

type noMailer struct{}

func (noMailer) Send(context.Context, authboss.Email) error {
	return errors.New("auth: no mail is sent")
}

// / userJSON is the public view of an account: id, email and username (null when there is none).
func userJSON(u *User) map[string]any {
	var username any
	if u.Username != "" {
		username = u.Username
	}
	return map[string]any{"id": u.ID, "email": u.Email, "username": username}
}

// PublicUser is userJSON for other packages.
func PublicUser(u *User) map[string]any { return userJSON(u) }

// jsonTime is the wire form of every time: RFC 3339 in UTC with a Z, keeping sub-seconds, so the
// value is exactly the stored instant.
func jsonTime(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

// TokenPairJSON is the public view of a pair: the TokenPair schema of the contract (the session id
// stays inside the access token).
func TokenPairJSON(p Pair) map[string]any {
	return map[string]any{
		"access_token":       p.AccessToken,
		"access_expires_at":  jsonTime(p.AccessExpires),
		"refresh_token":      p.RefreshToken,
		"refresh_expires_at": jsonTime(p.RefreshExpires),
	}
}

// NewBossHandler returns the HTTP handler for POST /login (call it with the path set to /login).
func NewBossHandler(accounts Accounts, sessions Sessions, bcryptCost int) (http.Handler, error) {
	ab, err := NewBoss(accounts, sessions, bcryptCost)
	if err != nil {
		return nil, err
	}
	return ab.LoadClientStateMiddleware(ab.Config.Core.Router), nil
}

// NewBoss builds the Authboss instance that serves POST /login (mount it under /v1/auth).
// bcryptCost is 12 in production; tests use a low value.
func NewBoss(dir Accounts, sessions Sessions, bcryptCost int) (*authboss.Authboss, error) {
	junk := make([]byte, 32)
	if _, err := rand.Read(junk); err != nil {
		return nil, err
	}
	dummy, err := bcrypt.GenerateFromPassword(junk, bcryptCost)
	if err != nil {
		return nil, err
	}

	ab := authboss.New()
	ab.Config.Paths.Mount = "/v1/auth"
	ab.Config.Modules.BCryptCost = bcryptCost
	ab.Config.Storage.Server = bossStorer{dir: dir, dummyHash: string(dummy)}
	ab.Config.Storage.SessionState = bearerState{}
	ab.Config.Core.ViewRenderer = defaults.JSONRenderer{}
	defaults.SetCore(&ab.Config, true, false)
	// Authboss logs the identifier a user typed ("failed to load user requested by pid"); we log nothing.
	ab.Config.Core.Logger = discardLogger{}
	ab.Config.Core.Mailer = noMailer{}
	ab.Config.Core.BodyReader = loginBodyReader{}
	ab.Config.Core.Responder = jsonResponder{}
	ab.Config.Core.Redirector = jsonRedirector{}
	ab.Config.Core.ErrorHandler = jsonErrors{}

	if err := ab.Init("auth"); err != nil {
		return nil, errors.New("auth: cannot start the sign-in module")
	}

	ab.Events.After(authboss.EventAuth, func(w http.ResponseWriter, r *http.Request, _ bool) (bool, error) {
		u, _ := r.Context().Value(authboss.CTXKeyUser).(*bossUser)
		if u == nil || u.dummy || u.user == nil {
			writeError(w, http.StatusUnauthorized, "unauthenticated", "Invalid credentials.")
			return true, nil
		}
		// The session is created only if the hash that was just verified is still the stored one: a
		// password change or reset that committed in between must not be outlived by this sign-in. It
		// then answers exactly like a wrong password (and counts like one in the throttle).
		pair, err := sessions.CreateForPassword(r.Context(), u.user.ID, r.Header.Get("X-Client-Platform"), u.user.PasswordHash)
		if errors.Is(err, ErrPasswordChanged) || errors.Is(err, ErrUserNotFound) {
			writeError(w, http.StatusUnauthorized, "unauthenticated", "Invalid credentials.")
			return true, nil
		}
		if err != nil {
			return false, err
		}
		answer := TokenPairJSON(pair) // the LoginResponse schema: the pair and the user
		answer["user"] = userJSON(u.user)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		return true, json.NewEncoder(w).Encode(answer)
	})
	return ab, nil
}
