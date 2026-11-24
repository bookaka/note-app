// Package teams holds teams, memberships, invitations and the account limit (P3b, BR1, BR14, BR15,
// BR17). Every decision about who may act on a team comes from the permission module
// (Authorizer.AuthorizeTeam / MaintainTeam); this package never checks a role by itself except to
// keep the last-owner rule, which is about the team's state, not about the caller.
//
// Atomicity:
//   - Accepting an invitation for a new account locks the server_settings row, counts accounts,
//     creates the account and the membership and uses up the invitation in one transaction. A
//     refusal rolls everything back, so the invitation stays valid.
//   - Creating a team takes a per-user advisory lock before it counts the user's teams.
//   - Every membership change runs under the team row lock taken by AuthorizeTeam, so two owners
//     demoting each other at the same moment cannot leave the team without an owner.
//
// Shares (P4): every end of a membership and every team deletion ends, in the same transaction,
// the shares that came through the team in both directions (BR16, shares.EndThroughTeamTx).
package teams

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/audit"
	"note/api/internal/auth"
	"note/api/internal/db"
	"note/api/internal/permission"
	"note/api/internal/shares"
)

// Limits (R5.AC7, BR1, design D14).
const (
	MaxTeamsCreated       = 3
	InvitationTTL         = 7 * 24 * time.Hour
	MaxPendingInvitations = 20
	maxNameChars          = 100
	codePrefix            = "ni_"
	codeBytes             = 32
	teamCreateLockNS      = int32(7273)
)

// Errors. permission.ErrForbiddenOrMissing and permission.ErrNotOwner are also returned.
var (
	ErrInvalid           = errors.New("teams: invalid request")
	ErrConflict          = errors.New("teams: the id is already used")
	ErrTeamLimit         = errors.New("teams: team limit reached")
	ErrAccountLimit      = errors.New("teams: account limit reached")
	ErrAccountExists     = errors.New("teams: an account with that email exists")
	ErrInvitationInvalid = errors.New("teams: the invitation is not valid")
	ErrInvitationLimit   = errors.New("teams: too many pending invitations")
	ErrAlreadyMember     = errors.New("teams: already a member")
	ErrLastOwner         = errors.New("teams: the team needs another owner first")
)

// invalid is ErrInvalid with a message for the client.
type invalid struct{ msg string }

func (e invalid) Error() string { return "teams: " + e.msg }
func (e invalid) Unwrap() error { return ErrInvalid }

// Message returns the client message of an ErrInvalid.
func Message(err error) string {
	var v invalid
	if errors.As(err, &v) {
		return v.msg
	}
	return "The request is not valid."
}

// Team is a team as one member sees it.
type Team struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Role        string    `json:"role"`
	MemberCount int       `json:"member_count"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// Member is one membership of a team.
type Member struct {
	UserID   string    `json:"user_id"`
	Email    string    `json:"email"`
	Role     string    `json:"role"`
	JoinedAt time.Time `json:"joined_at"`
}

// Detail is a team with its members.
type Detail struct {
	Team
	Members []Member `json:"members"`
}

// Invitation is a pending invitation (never its code).
type Invitation struct {
	ID        string    `json:"id"`
	CreatedBy string    `json:"created_by"`
	CreatedAt time.Time `json:"created_at"`
	ExpiresAt time.Time `json:"expires_at"`
}

// NewInvitation is a just-created invitation with its code, which is shown only this once.
type NewInvitation struct {
	Invitation Invitation `json:"invitation"`
	Code       string     `json:"code"`
}

// Preview is what a code holder sees before accepting.
type Preview struct {
	TeamName  string    `json:"team_name"`
	ExpiresAt time.Time `json:"expires_at"`
}

// Service is the teams service.
type Service struct {
	pool   *pgxpool.Pool
	authz  *permission.Authorizer
	audit  *audit.Logger
	rand   func([]byte) (int, error)
	shares *shares.Service
}

// New returns the service. auditLog may be nil.
func New(pool *pgxpool.Pool, authz *permission.Authorizer, auditLog *audit.Logger) *Service {
	return &Service{pool: pool, authz: authz, audit: auditLog, rand: rand.Read, shares: shares.New(pool, authz, auditLog)}
}

// SetShareNotifier sets who is told when membership changes end shares (the live hub; wiring).
func (s *Service) SetShareNotifier(n shares.Notifier) { s.shares.SetNotifier(n) }

var uuidShape = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func normalizeID(id string) (string, bool) {
	id = strings.ToLower(id)
	return id, uuidShape.MatchString(id)
}

func cleanName(name string) (string, error) {
	name = strings.TrimSpace(name)
	n := utf8.RuneCountInString(name)
	if !utf8.ValidString(name) || n < 1 || n > maxNameChars || strings.ContainsFunc(name, isControl) {
		return "", invalid{"The team name must be 1 to 100 characters, without line breaks."}
	}
	return name, nil
}

func isControl(r rune) bool { return r < 0x20 || r == 0x7f }

func utc(t time.Time) time.Time { return t.UTC() }

// ---- Teams -----------------------------------------------------------------------------------

// List returns the scope's teams, ordered by name then id.
func (s *Service) List(ctx context.Context, scope permission.Scope) ([]Team, error) {
	if !scope.Valid() {
		return nil, permission.ErrForbiddenOrMissing
	}
	rows, err := s.pool.Query(ctx,
		`SELECT t.id::text, t.name, m.role,
		        (SELECT count(*) FROM team_members c WHERE c.team_id = t.id),
		        t.created_at, t.updated_at
		 FROM team_members m JOIN teams t ON t.id = m.team_id
		 WHERE m.user_id = $1::uuid
		 ORDER BY lower(t.name), t.id`, scope.Actor())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Team{}
	for rows.Next() {
		var t Team
		if err := rows.Scan(&t.ID, &t.Name, &t.Role, &t.MemberCount, &t.CreatedAt, &t.UpdatedAt); err != nil {
			return nil, err
		}
		t.CreatedAt, t.UpdatedAt = utc(t.CreatedAt), utc(t.UpdatedAt)
		out = append(out, t)
	}
	return out, rows.Err()
}

// Create makes a team with a client-chosen id; the caller becomes its owner. A repeat of the same
// request (same id, same creator, same name) answers the existing team with created=false.
func (s *Service) Create(ctx context.Context, scope permission.Scope, id, name string) (team Team, created bool, err error) {
	if !scope.Valid() {
		return Team{}, false, permission.ErrForbiddenOrMissing
	}
	id, ok := normalizeID(id)
	if !ok {
		return Team{}, false, invalid{"id must be a UUID."}
	}
	if name, err = cleanName(name); err != nil {
		return Team{}, false, err
	}
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1, hashtext($2))`, teamCreateLockNS, scope.Actor()); err != nil {
			return err
		}
		var existingBy, existingName string
		err := tx.QueryRow(ctx, `SELECT created_by::text, name FROM teams WHERE id = $1::uuid`, id).Scan(&existingBy, &existingName)
		switch {
		case err == nil:
			if existingBy != scope.Actor() || existingName != name {
				return ErrConflict
			}
			// A replay: answer the team as the caller sees it now (they may have left it since).
			team, err = teamFor(ctx, tx, id, scope.Actor())
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrConflict
			}
			return err
		case !errors.Is(err, pgx.ErrNoRows):
			return err
		}
		var count int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM teams WHERE created_by = $1::uuid`, scope.Actor()).Scan(&count); err != nil {
			return err
		}
		if count >= MaxTeamsCreated {
			return ErrTeamLimit
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO teams (id, name, created_by) VALUES ($1::uuid, $2, $3::uuid)`, id, name, scope.Actor()); err != nil {
			if isUniqueViolation(err) {
				return ErrConflict
			}
			return err
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO team_members (team_id, user_id, role) VALUES ($1::uuid, $2::uuid, 'owner')`, id, scope.Actor()); err != nil {
			return err
		}
		created = true
		team, err = teamFor(ctx, tx, id, scope.Actor())
		return err
	})
	if err != nil {
		return Team{}, false, err
	}
	if created {
		s.audit.Event("team_created", map[string]string{"user_id": scope.Actor(), "team_id": id})
	}
	return team, created, nil
}

func teamFor(ctx context.Context, q pgx.Tx, teamID, userID string) (Team, error) {
	var t Team
	err := q.QueryRow(ctx,
		`SELECT t.id::text, t.name, m.role,
		        (SELECT count(*) FROM team_members c WHERE c.team_id = t.id),
		        t.created_at, t.updated_at
		 FROM teams t JOIN team_members m ON m.team_id = t.id AND m.user_id = $2::uuid
		 WHERE t.id = $1::uuid`, teamID, userID).Scan(&t.ID, &t.Name, &t.Role, &t.MemberCount, &t.CreatedAt, &t.UpdatedAt)
	t.CreatedAt, t.UpdatedAt = utc(t.CreatedAt), utc(t.UpdatedAt)
	return t, err
}

func membersOf(ctx context.Context, tx pgx.Tx, teamID string) ([]Member, error) {
	rows, err := tx.Query(ctx,
		`SELECT m.user_id::text, u.email::text, m.role, m.joined_at
		 FROM team_members m JOIN users u ON u.id = m.user_id
		 WHERE m.team_id = $1::uuid
		 ORDER BY m.role <> 'owner', lower(u.email::text), m.user_id`, teamID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Member{}
	for rows.Next() {
		var m Member
		if err := rows.Scan(&m.UserID, &m.Email, &m.Role, &m.JoinedAt); err != nil {
			return nil, err
		}
		m.JoinedAt = utc(m.JoinedAt)
		out = append(out, m)
	}
	return out, rows.Err()
}

// Get returns a team the caller belongs to, with its members.
func (s *Service) Get(ctx context.Context, scope permission.Scope, teamID string) (Detail, error) {
	var d Detail
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.AuthorizeTeam(ctx, tx, scope.Actor(), teamID, permission.TeamView)
		if err != nil {
			return err
		}
		if d.Team, err = teamFor(ctx, tx, g.TeamID(), g.Actor()); err != nil {
			return err
		}
		d.Members, err = membersOf(ctx, tx, g.TeamID())
		return err
	})
	return d, err
}

// Rename changes the team's name (owners).
func (s *Service) Rename(ctx context.Context, scope permission.Scope, teamID, name string) (Team, error) {
	name, err := cleanName(name)
	if err != nil {
		return Team{}, err
	}
	var t Team
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.AuthorizeTeam(ctx, tx, scope.Actor(), teamID, permission.TeamManage)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE teams SET name = $2, updated_at = now() WHERE id = $1::uuid AND name <> $2`, g.TeamID(), name); err != nil {
			return err
		}
		t, err = teamFor(ctx, tx, g.TeamID(), g.Actor())
		return err
	})
	return t, err
}

// Delete deletes the team (owners): its memberships and invitations end; notes stay with their
// owners (BR17). Every share that came through the team ends.
func (s *Service) Delete(ctx context.Context, scope permission.Scope, teamID string) error {
	var id string
	var ended []shares.Ended
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.AuthorizeTeam(ctx, tx, scope.Actor(), teamID, permission.TeamManage)
		if err != nil {
			return err
		}
		id = g.TeamID()
		if ended, err = s.shares.EndThroughTeamTx(ctx, tx, g, ""); err != nil {
			return err
		}
		return deleteTeamLocked(ctx, tx, g)
	})
	if err == nil {
		s.audit.Event("team_deleted", map[string]string{"user_id": scope.Actor(), "team_id": id})
		s.shares.Notify(ended)
	}
	return err
}

func deleteTeamLocked(ctx context.Context, tx pgx.Tx, g permission.TeamGranted) error {
	if !(g.Is(permission.TeamManage) || g.Is(permission.TeamMaintain)) || !g.HeldBy(tx) {
		return permission.ErrForbiddenOrMissing
	}
	// Memberships and invitations go with the row (ON DELETE CASCADE).
	_, err := tx.Exec(ctx, `DELETE FROM teams WHERE id = $1::uuid`, g.TeamID())
	return err
}

// ---- Members ---------------------------------------------------------------------------------

// SetRole promotes or demotes a member (owners). Demoting the last owner is ErrLastOwner.
func (s *Service) SetRole(ctx context.Context, scope permission.Scope, teamID, userID, role string) (Member, error) {
	if role != permission.RoleOwner && role != permission.RoleMember {
		return Member{}, invalid{"role must be owner or member."}
	}
	target, ok := normalizeID(userID)
	if !ok {
		return Member{}, permission.ErrForbiddenOrMissing
	}
	var m Member
	changed := false
	var team string
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.AuthorizeTeam(ctx, tx, scope.Actor(), teamID, permission.TeamManage)
		if err != nil {
			return err
		}
		team = g.TeamID()
		current, err := roleOf(ctx, tx, team, target)
		if err != nil {
			return err
		}
		if current != role {
			if current == permission.RoleOwner {
				if err := needAnotherOwner(ctx, tx, team, target); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx,
				`UPDATE team_members SET role = $3 WHERE team_id = $1::uuid AND user_id = $2::uuid`, team, target, role); err != nil {
				return err
			}
			changed = true
		}
		return tx.QueryRow(ctx,
			`SELECT m.user_id::text, u.email::text, m.role, m.joined_at FROM team_members m JOIN users u ON u.id = m.user_id
			 WHERE m.team_id = $1::uuid AND m.user_id = $2::uuid`, team, target).Scan(&m.UserID, &m.Email, &m.Role, &m.JoinedAt)
	})
	if err != nil {
		return Member{}, err
	}
	m.JoinedAt = utc(m.JoinedAt)
	if changed {
		s.audit.Event("role_changed", map[string]string{"user_id": scope.Actor(), "team_id": team, "target_user_id": target, "role": role})
	}
	return m, nil
}

// Remove ends a membership. An owner may remove anyone; a member may remove only themself (leave).
// The last owner cannot go (ErrLastOwner). The shares that came through this team end in both
// directions (BR16).
func (s *Service) Remove(ctx context.Context, scope permission.Scope, teamID, userID string) error {
	target, ok := normalizeID(userID)
	if !ok || !scope.Valid() {
		return permission.ErrForbiddenOrMissing
	}
	self := target == scope.Actor()
	action := permission.TeamManage
	if self {
		action = permission.TeamLeave
	}
	var team string
	var ended []shares.Ended
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.AuthorizeTeam(ctx, tx, scope.Actor(), teamID, action)
		if err != nil {
			return err
		}
		team = g.TeamID()
		if err := removeLocked(ctx, tx, g, target); err != nil {
			return err
		}
		ended, err = s.shares.EndThroughTeamTx(ctx, tx, g, target)
		return err
	})
	if err != nil {
		return err
	}
	s.shares.Notify(ended)
	if self {
		s.audit.Event("member_left", map[string]string{"user_id": scope.Actor(), "team_id": team, "target_user_id": target})
	} else {
		s.audit.Event("member_removed", map[string]string{"user_id": scope.Actor(), "team_id": team, "target_user_id": target})
	}
	return nil
}

func removeLocked(ctx context.Context, tx pgx.Tx, g permission.TeamGranted, target string) error {
	if !(g.Is(permission.TeamManage) || g.Is(permission.TeamLeave) || g.Is(permission.TeamMaintain)) || !g.HeldBy(tx) {
		return permission.ErrForbiddenOrMissing
	}
	if g.Is(permission.TeamLeave) && target != g.Actor() {
		return permission.ErrForbiddenOrMissing
	}
	current, err := roleOf(ctx, tx, g.TeamID(), target)
	if err != nil {
		return err
	}
	if current == permission.RoleOwner {
		if err := needAnotherOwner(ctx, tx, g.TeamID(), target); err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, `DELETE FROM team_members WHERE team_id = $1::uuid AND user_id = $2::uuid`, g.TeamID(), target)
	return err
}

// roleOf is the target's role; a non-member is ErrForbiddenOrMissing.
func roleOf(ctx context.Context, tx pgx.Tx, team, user string) (string, error) {
	var role string
	err := tx.QueryRow(ctx, `SELECT role FROM team_members WHERE team_id = $1::uuid AND user_id = $2::uuid`, team, user).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", permission.ErrForbiddenOrMissing
	}
	return role, err
}

// needAnotherOwner refuses when user is the team's only owner. Callers hold the team lock.
func needAnotherOwner(ctx context.Context, tx pgx.Tx, team, user string) error {
	var others int
	if err := tx.QueryRow(ctx,
		`SELECT count(*) FROM team_members WHERE team_id = $1::uuid AND role = 'owner' AND user_id <> $2::uuid`, team, user).Scan(&others); err != nil {
		return err
	}
	if others == 0 {
		return ErrLastOwner
	}
	return nil
}

// ---- Invitations -----------------------------------------------------------------------------

// Invitations lists the team's pending invitations (owners), newest first.
func (s *Service) Invitations(ctx context.Context, scope permission.Scope, teamID string) ([]Invitation, error) {
	var out []Invitation
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.AuthorizeTeam(ctx, tx, scope.Actor(), teamID, permission.TeamManage)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx,
			`SELECT id::text, created_by::text, created_at, expires_at FROM invitations
			 WHERE team_id = $1::uuid AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
			 ORDER BY created_at DESC, id`, g.TeamID())
		if err != nil {
			return err
		}
		defer rows.Close()
		out = []Invitation{}
		for rows.Next() {
			var inv Invitation
			if err := rows.Scan(&inv.ID, &inv.CreatedBy, &inv.CreatedAt, &inv.ExpiresAt); err != nil {
				return err
			}
			inv.CreatedAt, inv.ExpiresAt = utc(inv.CreatedAt), utc(inv.ExpiresAt)
			out = append(out, inv)
		}
		return rows.Err()
	})
	return out, err
}

// Invite creates an invitation (owners) and returns its code, which is never stored or shown again.
func (s *Service) Invite(ctx context.Context, scope permission.Scope, teamID string) (NewInvitation, error) {
	raw := make([]byte, codeBytes)
	if _, err := s.rand(raw); err != nil {
		return NewInvitation{}, err
	}
	code := codePrefix + base64.RawURLEncoding.EncodeToString(raw)
	hash := sha256.Sum256([]byte(code))
	var out NewInvitation
	var team string
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.AuthorizeTeam(ctx, tx, scope.Actor(), teamID, permission.TeamManage)
		if err != nil {
			return err
		}
		team = g.TeamID()
		var pending int
		if err := tx.QueryRow(ctx,
			`SELECT count(*) FROM invitations WHERE team_id = $1::uuid AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()`,
			team).Scan(&pending); err != nil {
			return err
		}
		if pending >= MaxPendingInvitations {
			return ErrInvitationLimit
		}
		inv := &out.Invitation
		if err := tx.QueryRow(ctx,
			`INSERT INTO invitations (team_id, token_hash, created_by, expires_at)
			 VALUES ($1::uuid, $2, $3::uuid, now() + make_interval(secs => $4))
			 RETURNING id::text, created_by::text, created_at, expires_at`,
			team, hash[:], g.Actor(), InvitationTTL.Seconds()).Scan(&inv.ID, &inv.CreatedBy, &inv.CreatedAt, &inv.ExpiresAt); err != nil {
			return err
		}
		inv.CreatedAt, inv.ExpiresAt = utc(inv.CreatedAt), utc(inv.ExpiresAt)
		return nil
	})
	if err != nil {
		return NewInvitation{}, err
	}
	out.Code = code
	s.audit.Event("invitation_created", map[string]string{"user_id": scope.Actor(), "team_id": team, "invitation_id": out.Invitation.ID})
	return out, nil
}

// RevokeInvitation ends a pending invitation (owners). A used, revoked or unknown one is
// ErrForbiddenOrMissing.
func (s *Service) RevokeInvitation(ctx context.Context, scope permission.Scope, teamID, invitationID string) error {
	inv, ok := normalizeID(invitationID)
	if !ok {
		return permission.ErrForbiddenOrMissing
	}
	var team string
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.AuthorizeTeam(ctx, tx, scope.Actor(), teamID, permission.TeamManage)
		if err != nil {
			return err
		}
		team = g.TeamID()
		tag, err := tx.Exec(ctx,
			`UPDATE invitations SET revoked_at = now()
			 WHERE id = $1::uuid AND team_id = $2::uuid AND used_at IS NULL AND revoked_at IS NULL`, inv, team)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return permission.ErrForbiddenOrMissing
		}
		return nil
	})
	if err == nil {
		s.audit.Event("invitation_revoked", map[string]string{"user_id": scope.Actor(), "team_id": team, "invitation_id": inv})
	}
	return err
}

var codeShape = regexp.MustCompile(`^ni_[A-Za-z0-9_-]{43}$`)

// hashCode returns the stored form of a code, or false for a code that cannot be one of ours.
func hashCode(code string) ([]byte, bool) {
	code = strings.TrimSpace(code)
	if !codeShape.MatchString(code) {
		return nil, false
	}
	h := sha256.Sum256([]byte(code))
	return h[:], true
}

type lockedInvitation struct {
	id, team, teamName string
	expiresAt          time.Time
}

// lockInvitation finds a usable invitation by code and locks it, or ErrInvitationInvalid. Lock
// order is the same everywhere: the team (advisory lock, then its row), then the invitation, then
// server_settings. So the invitation is first looked up without a lock to learn its team, the team
// is locked, and the invitation is then locked and checked again.
func lockInvitation(ctx context.Context, tx pgx.Tx, authz *permission.Authorizer, code string) (lockedInvitation, permission.TeamGranted, error) {
	hash, ok := hashCode(code)
	if !ok {
		return lockedInvitation{}, permission.TeamGranted{}, ErrInvitationInvalid
	}
	var team string
	err := tx.QueryRow(ctx, `SELECT team_id::text FROM invitations WHERE token_hash = $1`, hash).Scan(&team)
	if errors.Is(err, pgx.ErrNoRows) {
		return lockedInvitation{}, permission.TeamGranted{}, ErrInvitationInvalid
	}
	if err != nil {
		return lockedInvitation{}, permission.TeamGranted{}, err
	}
	g, err := authz.MaintainTeam(ctx, tx, team)
	if errors.Is(err, permission.ErrForbiddenOrMissing) {
		return lockedInvitation{}, permission.TeamGranted{}, ErrInvitationInvalid
	}
	if err != nil {
		return lockedInvitation{}, permission.TeamGranted{}, err
	}
	var inv lockedInvitation
	err = tx.QueryRow(ctx,
		`SELECT i.id::text, i.team_id::text, t.name, i.expires_at
		 FROM invitations i JOIN teams t ON t.id = i.team_id
		 WHERE i.token_hash = $1 AND i.team_id = $2::uuid
		   AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
		 FOR UPDATE OF i`, hash, g.TeamID()).Scan(&inv.id, &inv.team, &inv.teamName, &inv.expiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return lockedInvitation{}, permission.TeamGranted{}, ErrInvitationInvalid
	}
	return inv, g, err
}

// PreviewInvitation tells a code holder which team the code is for.
func (s *Service) PreviewInvitation(ctx context.Context, code string) (Preview, error) {
	hash, ok := hashCode(code)
	if !ok {
		return Preview{}, ErrInvitationInvalid
	}
	var p Preview
	err := s.pool.QueryRow(ctx,
		`SELECT t.name, i.expires_at FROM invitations i JOIN teams t ON t.id = i.team_id
		 WHERE i.token_hash = $1 AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()`,
		hash).Scan(&p.TeamName, &p.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Preview{}, ErrInvitationInvalid
	}
	p.ExpiresAt = utc(p.ExpiresAt)
	return p, err
}

var emailShape = regexp.MustCompile(`^[^@\s[:cntrl:]]+@[^@\s[:cntrl:]]+\.[^@\s[:cntrl:]]+$`)

// Accept creates an account from an invitation and adds it to the team (BR1, BR15). It returns
// the new user's id. Refusals change nothing, so the invitation stays valid.
func (s *Service) Accept(ctx context.Context, code, email, password string) (string, error) {
	email = strings.TrimSpace(email)
	if len(email) > 320 || !emailShape.MatchString(email) {
		return "", invalid{"The email address is not valid."}
	}
	if err := auth.ValidateNewPassword(password); err != nil {
		return "", invalid{err.Error()}
	}
	// Reject a bad code before the slow hash; the invitation is checked again under the lock.
	if _, ok := hashCode(code); !ok {
		return "", ErrInvitationInvalid
	}
	hash, err := auth.HashPassword(password)
	if err != nil {
		return "", invalid{err.Error()}
	}
	var userID string
	var inv lockedInvitation
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if inv, _, err = lockInvitation(ctx, tx, s.authz, code); err != nil {
			return err
		}
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE email = $1)`, email).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return ErrAccountExists
		}
		// The limit check and the account creation are one step: concurrent accepts wait here.
		var limit, used int
		if err := tx.QueryRow(ctx, `SELECT account_limit FROM server_settings WHERE id = 1 FOR UPDATE`).Scan(&limit); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM users WHERE disabled_at IS NULL`).Scan(&used); err != nil {
			return err
		}
		if used >= limit {
			return ErrAccountLimit
		}
		if err := tx.QueryRow(ctx,
			`INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id::text`, email, hash).Scan(&userID); err != nil {
			if isUniqueViolation(err) {
				return ErrAccountExists
			}
			return err
		}
		return join(ctx, tx, inv, userID)
	})
	if err != nil {
		return "", err
	}
	s.audit.Event("account_created", map[string]string{"user_id": userID, "team_id": inv.team, "invitation_id": inv.id, "actor": "invitation"})
	s.audit.Event("invitation_used", map[string]string{"user_id": userID, "team_id": inv.team, "invitation_id": inv.id})
	return userID, nil
}

// Join adds the signed-in user to the invitation's team. The account limit does not apply: it
// counts accounts, not memberships (BR15). A member gets ErrAlreadyMember and the invitation
// stays valid.
func (s *Service) Join(ctx context.Context, scope permission.Scope, code string) (Team, error) {
	if !scope.Valid() {
		return Team{}, permission.ErrForbiddenOrMissing
	}
	var t Team
	var inv lockedInvitation
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		var err error
		var g permission.TeamGranted
		if inv, g, err = lockInvitation(ctx, tx, s.authz, code); err != nil {
			return err
		}
		var member bool
		if err := tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM team_members WHERE team_id = $1::uuid AND user_id = $2::uuid)`, g.TeamID(), scope.Actor()).Scan(&member); err != nil {
			return err
		}
		if member {
			return ErrAlreadyMember
		}
		if err := join(ctx, tx, inv, scope.Actor()); err != nil {
			return err
		}
		t, err = teamFor(ctx, tx, inv.team, scope.Actor())
		return err
	})
	if err != nil {
		return Team{}, err
	}
	s.audit.Event("member_joined", map[string]string{"user_id": scope.Actor(), "team_id": inv.team, "invitation_id": inv.id})
	s.audit.Event("invitation_used", map[string]string{"user_id": scope.Actor(), "team_id": inv.team, "invitation_id": inv.id})
	return t, nil
}

// join adds user as a member and uses up the locked invitation.
func join(ctx context.Context, tx pgx.Tx, inv lockedInvitation, user string) error {
	if _, err := tx.Exec(ctx,
		`INSERT INTO team_members (team_id, user_id, role) VALUES ($1::uuid, $2::uuid, 'member')`, inv.team, user); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE invitations SET used_at = now(), used_by = $2::uuid WHERE id = $1::uuid`, inv.id, user)
	return err
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}
