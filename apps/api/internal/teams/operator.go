package teams

import (
	"context"
	"errors"
	"strconv"

	"github.com/jackc/pgx/v5"

	"note/api/internal/auth"
	"note/api/internal/db"
	"note/api/internal/permission"
	"note/api/internal/shares"
)

// The functions in this file are the operator's (api admin ...). No HTTP handler calls them.

// ErrUserNotFound means no enabled account has that id.
var ErrUserNotFound = errors.New("teams: no such enabled account")

// AccountUsage is how many accounts count against the limit, and the limit.
type AccountUsage struct {
	Used  int
	Limit int
}

// Accounts returns the account usage.
func (s *Service) Accounts(ctx context.Context) (AccountUsage, error) {
	var u AccountUsage
	err := s.pool.QueryRow(ctx,
		`SELECT (SELECT count(*) FROM users WHERE disabled_at IS NULL), account_limit FROM server_settings WHERE id = 1`).Scan(&u.Used, &u.Limit)
	return u, err
}

// SetAccountLimit sets the limit (at least 1). Lowering it below the current count keeps every
// existing account working; it only stops new ones (US21).
func (s *Service) SetAccountLimit(ctx context.Context, limit int) error {
	if limit < 1 || limit > 100000 {
		return invalid{"The limit must be between 1 and 100000."}
	}
	if _, err := s.pool.Exec(ctx, `UPDATE server_settings SET account_limit = $1 WHERE id = 1`, limit); err != nil {
		return err
	}
	s.audit.Event("account_limit_set", map[string]string{"actor": "cli", "limit": strconv.Itoa(limit)})
	return nil
}

// RemovalReport says what removing an account did to its teams.
type RemovalReport struct {
	TeamsLeft    []string // memberships ended
	TeamsDeleted []string // the account was the only member
	Promoted     map[string]string
}

// RemoveAccount disables an account (it no longer counts against the limit and cannot sign in),
// ends every session and every membership. Where it was the last owner, the longest-standing
// other member becomes owner; a team with no other member is deleted (design D13). Notes stay.
func (s *Service) RemoveAccount(ctx context.Context, userID string) (RemovalReport, error) {
	user, ok := normalizeID(userID)
	if !ok {
		return RemovalReport{}, ErrUserNotFound
	}
	rep := RemovalReport{Promoted: map[string]string{}}
	var ended []shares.Ended
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		rep = RemovalReport{Promoted: map[string]string{}}
		ended = nil
		// FOR NO KEY UPDATE does not block the KEY SHARE lock a membership insert takes on the
		// user row, so a concurrent join cannot deadlock with this.
		var disabled bool
		err := tx.QueryRow(ctx, `SELECT disabled_at IS NOT NULL FROM users WHERE id = $1::uuid FOR NO KEY UPDATE`, user).Scan(&disabled)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && disabled) {
			return ErrUserNotFound
		}
		if err != nil {
			return err
		}
		teamIDs, err := ids(ctx, tx, `SELECT team_id::text FROM team_members WHERE user_id = $1::uuid ORDER BY team_id`, user)
		if err != nil {
			return err
		}
		for _, team := range teamIDs {
			g, err := s.authz.MaintainTeam(ctx, tx, team)
			if errors.Is(err, permission.ErrForbiddenOrMissing) {
				continue
			}
			if err != nil {
				return err
			}
			deleted, promoted, gone, err := s.leaveForOperator(ctx, tx, g, user)
			if err != nil {
				return err
			}
			ended = append(ended, gone...)
			switch {
			case deleted:
				rep.TeamsDeleted = append(rep.TeamsDeleted, team)
			default:
				rep.TeamsLeft = append(rep.TeamsLeft, team)
				if promoted != "" {
					rep.Promoted[team] = promoted
				}
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET disabled_at = now() WHERE id = $1::uuid`, user); err != nil {
			return err
		}
		return auth.RevokeAllTx(ctx, tx, user)
	})
	if err != nil {
		return RemovalReport{}, err
	}
	s.shares.Notify(ended)
	for team, promoted := range rep.Promoted {
		s.audit.Event("role_changed", map[string]string{"actor": "cli", "team_id": team, "target_user_id": promoted, "role": permission.RoleOwner})
	}
	for _, team := range rep.TeamsDeleted {
		s.audit.Event("team_deleted", map[string]string{"actor": "cli", "team_id": team})
	}
	for _, team := range rep.TeamsLeft {
		s.audit.Event("member_removed", map[string]string{"actor": "cli", "team_id": team, "target_user_id": user})
	}
	s.audit.Event("account_removed", map[string]string{"actor": "cli", "target_user_id": user})
	return rep, nil
}

// leaveForOperator ends user's membership under the operator's grant, keeping the team owned: if
// user is the only owner, the longest-standing other member is promoted; if nobody else is left,
// the team is deleted. The shares through the team that involve user end (all of them when the
// team goes). A non-member changes nothing.
func (s *Service) leaveForOperator(ctx context.Context, tx pgx.Tx, g permission.TeamGranted, user string) (deleted bool, promoted string, ended []shares.Ended, err error) {
	if !g.Is(permission.TeamMaintain) || !g.HeldBy(tx) {
		return false, "", nil, permission.ErrForbiddenOrMissing
	}
	role, err := roleOf(ctx, tx, g.TeamID(), user)
	if errors.Is(err, permission.ErrForbiddenOrMissing) {
		return false, "", nil, nil
	}
	if err != nil {
		return false, "", nil, err
	}
	if role == permission.RoleOwner && needAnotherOwner(ctx, tx, g.TeamID(), user) != nil {
		err := tx.QueryRow(ctx,
			`SELECT user_id::text FROM team_members WHERE team_id = $1::uuid AND user_id <> $2::uuid
			 ORDER BY joined_at, user_id LIMIT 1`, g.TeamID(), user).Scan(&promoted)
		if errors.Is(err, pgx.ErrNoRows) {
			if ended, err = s.shares.EndThroughTeamTx(ctx, tx, g, ""); err != nil {
				return false, "", nil, err
			}
			return true, "", ended, deleteTeamLocked(ctx, tx, g)
		}
		if err != nil {
			return false, "", nil, err
		}
		if _, err := tx.Exec(ctx,
			`UPDATE team_members SET role = 'owner' WHERE team_id = $1::uuid AND user_id = $2::uuid`, g.TeamID(), promoted); err != nil {
			return false, "", nil, err
		}
	}
	if _, err = tx.Exec(ctx, `DELETE FROM team_members WHERE team_id = $1::uuid AND user_id = $2::uuid`, g.TeamID(), user); err != nil {
		return false, "", nil, err
	}
	ended, err = s.shares.EndThroughTeamTx(ctx, tx, g, user)
	return false, promoted, ended, err
}

func ids(ctx context.Context, tx pgx.Tx, sql string, args ...any) ([]string, error) {
	rows, err := tx.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// ---- Audit replay (after a restore) ----------------------------------------------------------
// Each function re-applies one audited event to a restored database. They are idempotent: an
// event already reflected in the data changes nothing and reports applied=false.

func (s *Service) maintain(ctx context.Context, teamID string, fn func(tx pgx.Tx, g permission.TeamGranted) (bool, error)) (bool, error) {
	applied := false
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.MaintainTeam(ctx, tx, teamID)
		if errors.Is(err, permission.ErrForbiddenOrMissing) {
			return nil
		}
		if err != nil {
			return err
		}
		applied, err = fn(tx, g)
		return err
	})
	return applied, err
}

// ReplayTeamDeleted deletes the team if it still exists.
func (s *Service) ReplayTeamDeleted(ctx context.Context, teamID string) (bool, error) {
	return s.maintain(ctx, teamID, func(tx pgx.Tx, g permission.TeamGranted) (bool, error) {
		if _, err := s.shares.EndThroughTeamTx(ctx, tx, g, ""); err != nil {
			return false, err
		}
		return true, deleteTeamLocked(ctx, tx, g)
	})
}

// ReplayMemberGone ends a membership if it still exists, keeping the team owned (as the operator
// removal does).
func (s *Service) ReplayMemberGone(ctx context.Context, teamID, userID string) (bool, error) {
	user, ok := normalizeID(userID)
	if !ok {
		return false, nil
	}
	return s.maintain(ctx, teamID, func(tx pgx.Tx, g permission.TeamGranted) (bool, error) {
		if _, err := roleOf(ctx, tx, g.TeamID(), user); err != nil {
			return false, nil
		}
		_, _, _, err := s.leaveForOperator(ctx, tx, g, user)
		return err == nil, err
	})
}

// ReplayRoleChanged sets a member's role, unless that would leave the team without an owner.
func (s *Service) ReplayRoleChanged(ctx context.Context, teamID, userID, role string) (bool, error) {
	user, ok := normalizeID(userID)
	if !ok || (role != permission.RoleOwner && role != permission.RoleMember) {
		return false, nil
	}
	return s.maintain(ctx, teamID, func(tx pgx.Tx, g permission.TeamGranted) (bool, error) {
		current, err := roleOf(ctx, tx, g.TeamID(), user)
		if err != nil || current == role {
			return false, nil
		}
		if current == permission.RoleOwner && needAnotherOwner(ctx, tx, g.TeamID(), user) != nil {
			return false, nil
		}
		_, err = tx.Exec(ctx, `UPDATE team_members SET role = $3 WHERE team_id = $1::uuid AND user_id = $2::uuid`, g.TeamID(), user, role)
		return err == nil, err
	})
}

// ReplayMemberJoined re-adds a membership made after the backup, when both the team and the
// (enabled) account still exist in the restored data.
func (s *Service) ReplayMemberJoined(ctx context.Context, teamID, userID string) (bool, error) {
	user, ok := normalizeID(userID)
	if !ok {
		return false, nil
	}
	return s.maintain(ctx, teamID, func(tx pgx.Tx, g permission.TeamGranted) (bool, error) {
		tag, err := tx.Exec(ctx,
			`INSERT INTO team_members (team_id, user_id, role)
			 SELECT $1::uuid, id, 'member' FROM users WHERE id = $2::uuid AND disabled_at IS NULL
			 ON CONFLICT DO NOTHING`, g.TeamID(), user)
		return err == nil && tag.RowsAffected() == 1, err
	})
}

// ReplayInvitationUsed uses up an invitation again. If the account that used it is not in the
// restored data, the invitation is revoked instead: a code must never work twice.
func (s *Service) ReplayInvitationUsed(ctx context.Context, invitationID, userID string) (bool, error) {
	inv, ok := normalizeID(invitationID)
	if !ok {
		return false, nil
	}
	user, _ := normalizeID(userID)
	applied := false
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx,
			`UPDATE invitations SET used_at = now(), used_by = $2::uuid
			 WHERE id = $1::uuid AND used_at IS NULL AND revoked_at IS NULL
			   AND EXISTS (SELECT 1 FROM users WHERE id = $2::uuid)`, inv, user)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			tag, err = tx.Exec(ctx,
				`UPDATE invitations SET revoked_at = now() WHERE id = $1::uuid AND used_at IS NULL AND revoked_at IS NULL`, inv)
			if err != nil {
				return err
			}
		}
		applied = tag.RowsAffected() == 1
		return nil
	})
	return applied, err
}

// ReplayInvitationRevoked revokes an invitation that is still pending.
func (s *Service) ReplayInvitationRevoked(ctx context.Context, invitationID string) (bool, error) {
	inv, ok := normalizeID(invitationID)
	if !ok {
		return false, nil
	}
	tag, err := s.pool.Exec(ctx,
		`UPDATE invitations SET revoked_at = now() WHERE id = $1::uuid AND used_at IS NULL AND revoked_at IS NULL`, inv)
	return err == nil && tag.RowsAffected() == 1, err
}

// ReplayAccountRemoved removes the account again if it is still enabled.
func (s *Service) ReplayAccountRemoved(ctx context.Context, userID string) (bool, error) {
	_, err := s.RemoveAccount(ctx, userID)
	if errors.Is(err, ErrUserNotFound) {
		return false, nil
	}
	return err == nil, err
}

// RevokeAllSessions ends every session on the server and returns how many accounts had one (after a restore, the sessions table is as
// old as the backup, so sessions ended since would otherwise work again).
func (s *Service) RevokeAllSessions(ctx context.Context) (int64, error) {
	var n int64
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		users, err := ids(ctx, tx, `SELECT DISTINCT user_id::text FROM sessions WHERE revoked_at IS NULL ORDER BY 1`)
		if err != nil {
			return err
		}
		for _, u := range users {
			// RevokeAllTx also announces it, so a running server closes the user's sockets.
			if err := auth.RevokeAllTx(ctx, tx, u); err != nil {
				return err
			}
		}
		n = int64(len(users))
		return nil
	})
	return n, err
}
