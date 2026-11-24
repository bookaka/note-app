package permission

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

// TeamAction is what the caller wants to do with a team.
type TeamAction string

const (
	// TeamView reads the team, its members and its own membership.
	TeamView TeamAction = "team_view"
	// TeamManage renames or deletes the team, invites, revokes invitations, changes roles and
	// removes members. Owners only.
	TeamManage TeamAction = "team_manage"
	// TeamLeave ends the caller's own membership.
	TeamLeave TeamAction = "team_leave"
)

// Team roles as stored in team_members.role.
const (
	RoleOwner  = "owner"
	RoleMember = "member"
)

// ErrNotOwner means a team member (or a note's recipient) asked for an owner-only action. Unlike
// ErrForbiddenOrMissing it may be told to the caller: they already know the team or note exists.
var ErrNotOwner = errors.New("permission: only the owner may do this")

// DecideTeam decides a team action from the caller's role in the team ("" when not a member).
// A non-member learns nothing (ErrForbiddenOrMissing, the same value as for a missing team);
// unknown roles and actions are denied.
func DecideTeam(role string, action TeamAction) error {
	if role != RoleOwner && role != RoleMember {
		return ErrForbiddenOrMissing
	}
	switch action {
	case TeamView, TeamLeave:
		return nil
	case TeamManage:
		if role == RoleOwner {
			return nil
		}
		return ErrNotOwner
	default:
		return ErrForbiddenOrMissing
	}
}

// TeamGranted proves that AuthorizeTeam allowed an action on a team inside a transaction that holds
// the team row lock. Only this package can make a valid one.
type TeamGranted struct {
	ok     bool
	action TeamAction
	tx     pgx.Tx
	teamID string
	actor  string
	role   string
}

// Valid reports whether the grant came from AuthorizeTeam.
func (g TeamGranted) Valid() bool { return g.ok }

// Is reports whether this grant authorizes exactly this action.
func (g TeamGranted) Is(action TeamAction) bool { return g.ok && g.action == action }

// HeldBy reports whether the grant's locks belong to tx.
func (g TeamGranted) HeldBy(tx pgx.Tx) bool { return g.ok && g.tx != nil && tx != nil && g.tx == tx }

// TeamID is the team (lower case).
func (g TeamGranted) TeamID() string { return g.teamID }

// Actor is the caller (lower case).
func (g TeamGranted) Actor() string { return g.actor }

// Role is the caller's role in the team.
func (g TeamGranted) Role() string { return g.role }

// teamAdvisoryNamespace keeps team locks apart from note and folder locks.
const teamAdvisoryNamespace int32 = 7272

// AuthorizeTeam decides action for actor on the team inside tx. A non-member (or a missing team)
// is refused by a lock-free read; a member then locks the team row (FOR UPDATE for every action,
// so membership changes of one team are serialized and the last-owner rule cannot be raced) and
// is decided again on what the locked read shows.
func (a *Authorizer) AuthorizeTeam(ctx context.Context, tx pgx.Tx, actor, teamID string, action TeamAction) (TeamGranted, error) {
	if tx == nil {
		return TeamGranted{}, errors.New("permission: AuthorizeTeam needs a transaction")
	}
	actorID, okActor := normalize(actor)
	team, okTeam := normalize(teamID)
	if !okActor || !okTeam {
		return TeamGranted{}, ErrForbiddenOrMissing
	}
	role, err := teamRole(ctx, tx, team, actorID)
	if err != nil {
		return TeamGranted{}, err
	}
	if err := DecideTeam(role, action); err != nil {
		return TeamGranted{}, err
	}
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1, hashtext($2))`, teamAdvisoryNamespace, team); err != nil {
		return TeamGranted{}, err
	}
	if _, err := tx.Exec(ctx, `SELECT 1 FROM teams WHERE id = $1::uuid FOR UPDATE`, team); err != nil {
		return TeamGranted{}, err
	}
	role, err = teamRole(ctx, tx, team, actorID)
	if err != nil {
		return TeamGranted{}, err
	}
	if err := DecideTeam(role, action); err != nil {
		return TeamGranted{}, err
	}
	return TeamGranted{ok: true, action: action, tx: tx, teamID: team, actor: actorID, role: role}, nil
}

// MaintainTeam locks a team for an operator command (user removal, audit replay) the same way a
// member's action does, without a membership check. It answers ErrForbiddenOrMissing for a team
// that does not exist. It is never called from an HTTP handler.
func (a *Authorizer) MaintainTeam(ctx context.Context, tx pgx.Tx, teamID string) (TeamGranted, error) {
	if tx == nil {
		return TeamGranted{}, errors.New("permission: MaintainTeam needs a transaction")
	}
	team, ok := normalize(teamID)
	if !ok {
		return TeamGranted{}, ErrForbiddenOrMissing
	}
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1, hashtext($2))`, teamAdvisoryNamespace, team); err != nil {
		return TeamGranted{}, err
	}
	var found string
	err := tx.QueryRow(ctx, `SELECT id::text FROM teams WHERE id = $1::uuid FOR UPDATE`, team).Scan(&found)
	if errors.Is(err, pgx.ErrNoRows) {
		return TeamGranted{}, ErrForbiddenOrMissing
	}
	if err != nil {
		return TeamGranted{}, err
	}
	return TeamGranted{ok: true, action: TeamMaintain, tx: tx, teamID: team}, nil
}

// TeamMaintain is the operator's action on a team; only MaintainTeam grants it.
const TeamMaintain TeamAction = "team_maintain"

func teamRole(ctx context.Context, tx pgx.Tx, team, user string) (string, error) {
	var role string
	err := tx.QueryRow(ctx,
		`SELECT role FROM team_members WHERE team_id = $1::uuid AND user_id = $2::uuid`, team, user).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return role, err
}
