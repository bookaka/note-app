package httpapi

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"note/api/internal/auth"
	"note/api/internal/permission"
	"note/api/internal/teams"
)

// Error codes of the teams endpoints.
const (
	CodeTeamLimitReached       = "team_limit_reached"
	CodeAccountLimitReached    = "account_limit_reached"
	CodeAccountExists          = "account_exists"
	CodeInvitationInvalid      = "invitation_invalid"
	CodeInvitationLimitReached = "invitation_limit_reached"
	CodeAlreadyMember          = "already_member"
	CodeLastOwner              = "last_owner"
	CodeNotOwner               = "not_owner"
)

// Invitation limits (design D14): creating invitations per user, and the public preview and
// accept calls per address.
const (
	invitesPerHour        = 30
	invitationCallsPerMin = 20
	invitationBodyLimit   = 8 << 10
)

// TeamLimiters are the rate limiters of the teams endpoints; nil fields get the defaults.
type TeamLimiters struct {
	Invite *auth.Limiter // per user
	Public *auth.Limiter // per address, for preview and accept
}

func (r *Router) registerTeams() {
	if r.teamLimits.Invite == nil {
		r.teamLimits.Invite = auth.NewLimiter(time.Now, invitesPerHour, time.Hour)
	}
	if r.teamLimits.Public == nil {
		r.teamLimits.Public = auth.NewLimiter(time.Now, invitationCallsPerMin, time.Minute)
	}
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/teams", Permission: Authenticated, Handler: r.listTeams})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/teams", Permission: Authenticated, Handler: r.createTeam})
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/teams/:id", Permission: TeamMember, Handler: r.getTeam})
	r.Register(Spec{Method: http.MethodPatch, Path: "/v1/teams/:id", Permission: TeamOwnerOnly, Handler: r.renameTeam})
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/teams/:id", Permission: TeamOwnerOnly, Handler: r.deleteTeam})
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/teams/:id/invitations", Permission: TeamOwnerOnly, Handler: r.listInvitations})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/teams/:id/invitations", Permission: TeamOwnerOnly, Handler: r.createInvitation})
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/teams/:id/invitations/:invitation_id", Permission: TeamOwnerOnly, Handler: r.revokeInvitation})
	r.Register(Spec{Method: http.MethodPatch, Path: "/v1/teams/:id/members/:user_id", Permission: TeamOwnerOnly, Handler: r.setMemberRole})
	r.Register(Spec{Method: http.MethodDelete, Path: "/v1/teams/:id/members/:user_id", Permission: TeamMember, Handler: r.removeMember})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/invitations/preview", Permission: Public, Handler: r.previewInvitation, BodyLimit: invitationBodyLimit})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/invitations/accept", Permission: Public, Handler: r.acceptInvitation, BodyLimit: invitationBodyLimit})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/invitations/join", Permission: Authenticated, Handler: r.joinTeam, BodyLimit: invitationBodyLimit})
}

// teamError maps a teams service error to the contract.
func (r *Router) teamError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, permission.ErrForbiddenOrMissing):
		Fail(c, ErrNotFound())
	case errors.Is(err, permission.ErrNotOwner):
		Fail(c, &APIError{Status: http.StatusForbidden, Code: CodeNotOwner, Message: "Only an owner of the team can do this."})
	case errors.Is(err, teams.ErrInvalid):
		Fail(c, ErrValidation(teams.Message(err)))
	case errors.Is(err, teams.ErrConflict):
		Fail(c, ErrConflict("A team with that id already exists."))
	case errors.Is(err, teams.ErrTeamLimit):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeTeamLimitReached, Message: fmt.Sprintf("You can create at most %d teams.", teams.MaxTeamsCreated)})
	case errors.Is(err, teams.ErrAccountLimit):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeAccountLimitReached, Message: "The server has no room for another account. Ask the person who runs it; your invitation stays valid."})
	case errors.Is(err, teams.ErrAccountExists):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeAccountExists, Message: "An account with that email exists. Sign in and join with the code."})
	case errors.Is(err, teams.ErrInvitationInvalid):
		Fail(c, &APIError{Status: http.StatusNotFound, Code: CodeInvitationInvalid, Message: "This invitation is not valid. It may have expired or been used."})
	case errors.Is(err, teams.ErrInvitationLimit):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeInvitationLimitReached, Message: fmt.Sprintf("A team can have at most %d open invitations.", teams.MaxPendingInvitations)})
	case errors.Is(err, teams.ErrAlreadyMember):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeAlreadyMember, Message: "You are already a member of this team."})
	case errors.Is(err, teams.ErrLastOwner):
		Fail(c, &APIError{Status: http.StatusConflict, Code: CodeLastOwner, Message: "A team needs an owner. Make someone else an owner first, or delete the team."})
	default:
		r.deps.Logger.Error("teams request failed", "request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", err))
		Fail(c, ErrInternal())
	}
}

func (r *Router) listTeams(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	list, err := r.deps.Teams.List(c.Request.Context(), scope)
	if err != nil {
		r.teamError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": list})
}

type createTeamRequest struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (r *Router) createTeam(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var req createTeamRequest
	if !BindJSON(c, &req) {
		return
	}
	team, created, err := r.deps.Teams.Create(c.Request.Context(), scope, req.ID, req.Name)
	if err != nil {
		r.teamError(c, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	c.JSON(status, team)
}

func (r *Router) getTeam(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	d, err := r.deps.Teams.Get(c.Request.Context(), scope, c.Param("id"))
	if err != nil {
		r.teamError(c, err)
		return
	}
	c.JSON(http.StatusOK, d)
}

type renameTeamRequest struct {
	Name string `json:"name"`
}

func (r *Router) renameTeam(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var req renameTeamRequest
	if !BindJSON(c, &req) {
		return
	}
	t, err := r.deps.Teams.Rename(c.Request.Context(), scope, c.Param("id"), req.Name)
	if err != nil {
		r.teamError(c, err)
		return
	}
	c.JSON(http.StatusOK, t)
}

func (r *Router) deleteTeam(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	if err := r.deps.Teams.Delete(c.Request.Context(), scope, c.Param("id")); err != nil {
		r.teamError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (r *Router) listInvitations(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	list, err := r.deps.Teams.Invitations(c.Request.Context(), scope, c.Param("id"))
	if err != nil {
		r.teamError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": list})
}

func (r *Router) createInvitation(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	if wait := r.teamLimits.Invite.Allow("invite|" + scope.Actor()); wait > 0 {
		Fail(c, ErrRateLimited(int(math.Ceil(wait.Seconds()))))
		return
	}
	inv, err := r.deps.Teams.Invite(c.Request.Context(), scope, c.Param("id"))
	if err != nil {
		r.teamError(c, err)
		return
	}
	c.JSON(http.StatusCreated, inv)
}

func (r *Router) revokeInvitation(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	if err := r.deps.Teams.RevokeInvitation(c.Request.Context(), scope, c.Param("id"), c.Param("invitation_id")); err != nil {
		r.teamError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

type setRoleRequest struct {
	Role string `json:"role"`
}

func (r *Router) setMemberRole(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var req setRoleRequest
	if !BindJSON(c, &req) {
		return
	}
	m, err := r.deps.Teams.SetRole(c.Request.Context(), scope, c.Param("id"), c.Param("user_id"), req.Role)
	if err != nil {
		r.teamError(c, err)
		return
	}
	c.JSON(http.StatusOK, m)
}

func (r *Router) removeMember(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	if err := r.deps.Teams.Remove(c.Request.Context(), scope, c.Param("id"), c.Param("user_id")); err != nil {
		r.teamError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// publicLimited answers 429 when the address used its budget for the public invitation calls.
func (r *Router) publicLimited(c *gin.Context) bool {
	if wait := r.teamLimits.Public.Allow("invitation|" + c.ClientIP()); wait > 0 {
		Fail(c, ErrRateLimited(int(math.Ceil(wait.Seconds()))))
		return true
	}
	return false
}

type codeRequest struct {
	Code string `json:"code"`
}

func (r *Router) previewInvitation(c *gin.Context) {
	if r.publicLimited(c) {
		return
	}
	var req codeRequest
	if !BindJSON(c, &req) {
		return
	}
	p, err := r.deps.Teams.PreviewInvitation(c.Request.Context(), req.Code)
	if err != nil {
		r.teamError(c, err)
		return
	}
	c.JSON(http.StatusOK, p)
}

type acceptRequest struct {
	Code     string `json:"code"`
	Email    string `json:"email"`
	Password string `json:"password"`
}

// acceptInvitation creates the account, then starts its first session. If the session cannot be
// started the account still exists and the person signs in with the password they chose.
func (r *Router) acceptInvitation(c *gin.Context) {
	if r.publicLimited(c) {
		return
	}
	var req acceptRequest
	if !BindJSON(c, &req) {
		return
	}
	if len(req.Password) > maxPasswordInput {
		Fail(c, ErrValidation("The password is too long."))
		return
	}
	userID, err := r.deps.Teams.Accept(c.Request.Context(), req.Code, req.Email, req.Password)
	if err != nil {
		r.teamError(c, err)
		return
	}
	r.firstSession(c, userID)
}

// firstSession signs a just created account in and answers with its tokens (201, LoginResponse).
func (r *Router) firstSession(c *gin.Context, userID string) {
	if r.deps.Auth == nil {
		Fail(c, ErrInternal())
		return
	}
	pair, err := r.deps.Auth.Store.Create(c.Request.Context(), userID, c.GetHeader("X-Client-Platform"))
	if err != nil {
		r.deps.Logger.Error("first session of a new account failed", "request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", err))
		Fail(c, ErrInternal())
		return
	}
	u, err := r.deps.Auth.Accounts.FindByID(c.Request.Context(), userID)
	if err != nil {
		Fail(c, ErrInternal())
		return
	}
	answer := auth.TokenPairJSON(pair) // the LoginResponse schema: the pair and the user
	answer["user"] = viewOf(u)
	c.JSON(http.StatusCreated, answer)
}

func (r *Router) joinTeam(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var req codeRequest
	if !BindJSON(c, &req) {
		return
	}
	t, err := r.deps.Teams.Join(c.Request.Context(), scope, req.Code)
	if err != nil {
		r.teamError(c, err)
		return
	}
	c.JSON(http.StatusOK, t)
}
