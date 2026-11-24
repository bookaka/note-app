//go:build integration

package admin

import (
	"bytes"
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"note/api/internal/permission"
	"note/api/internal/teams"
)

// restoredState is a database as a backup left it: two teams, memberships, a pending invitation,
// a live note and a live session. The audit lines the test feeds in are what happened after.
type restoredState struct {
	alice, bob, carol       string
	kept, gone              string // teams
	pendingInv, usedByGhost string
	note                    string
	ghost                   string // an account created after the backup (not in the data)
}

func seed(t *testing.T, e *Env) restoredState {
	t.Helper()
	ctx := context.Background()
	var s restoredState
	user := func(email string) string {
		var id string
		if err := e.Pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id::text`, email).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	s.alice, s.bob, s.carol = user("alice@example.test"), user("bob@example.test"), user("carol@example.test")
	s.kept, s.gone = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
	s.note = "33333333-3333-4333-8333-333333333333"
	s.ghost = "44444444-4444-4444-8444-444444444444"
	for _, q := range []string{
		fmt.Sprintf(`INSERT INTO teams (id, name, created_by) VALUES ('%s', 'Kept', '%s'), ('%s', 'Gone', '%s')`, s.kept, s.alice, s.gone, s.alice),
		fmt.Sprintf(`INSERT INTO team_members (team_id, user_id, role) VALUES ('%s', '%s', 'owner'), ('%s', '%s', 'member'), ('%s', '%s', 'owner')`,
			s.kept, s.alice, s.kept, s.bob, s.gone, s.alice),
		fmt.Sprintf(`INSERT INTO notes (id, owner_id, title) VALUES ('%s', '%s', 'secret plan')`, s.note, s.bob),
		fmt.Sprintf(`INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ('%s', '\x01', now() + interval '1 day')`, s.alice),
	} {
		if _, err := e.Pool.Exec(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	inv := func() string {
		var id string
		if err := e.Pool.QueryRow(ctx,
			`INSERT INTO invitations (team_id, token_hash, created_by, expires_at)
			 VALUES ($1, sha256(gen_random_uuid()::text::bytea), $2, now() + interval '7 days') RETURNING id::text`, s.kept, s.alice).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	s.pendingInv, s.usedByGhost = inv(), inv()
	return s
}

func line(at time.Time, name string, fields map[string]string) string {
	parts := []string{fmt.Sprintf(`"time":%q`, at.UTC().Format(time.RFC3339)), `"event":"audit"`, fmt.Sprintf(`"audit_event":%q`, name)}
	for k, v := range fields {
		parts = append(parts, fmt.Sprintf("%q:%q", k, v))
	}
	return "{" + strings.Join(parts, ",") + "}"
}

func TestReplayReappliesWhatHappenedAfterTheBackupAndIsIdempotent(t *testing.T) {
	e, _ := newEnv(t)
	authz := permission.New()
	e.Authz = authz
	e.Teams = teams.New(e.Pool, authz, nil)
	ctx := context.Background()
	s := seed(t, e)

	backup := time.Now().Add(-time.Hour)
	before, after := backup.Add(-time.Minute), backup.Add(time.Minute)
	log := strings.Join([]string{
		`{"time":"x","level":"INFO","msg":"listening"}`, // the server's other logs are skipped
		"not json at all",
		// Before the backup: ignored even though it would change data.
		line(before, "team_deleted", map[string]string{"team_id": s.kept}),
		// After the backup.
		"api-1  | " + line(after, "team_deleted", map[string]string{"team_id": s.gone}),
		line(after, "role_changed", map[string]string{"team_id": s.kept, "target_user_id": s.bob, "role": "owner"}),
		line(after, "member_left", map[string]string{"team_id": s.kept, "target_user_id": s.alice}),
		line(after, "invitation_revoked", map[string]string{"team_id": s.kept, "invitation_id": s.pendingInv}),
		line(after, "account_created", map[string]string{"user_id": s.ghost, "team_id": s.kept, "invitation_id": s.usedByGhost}),
		line(after, "invitation_used", map[string]string{"user_id": s.ghost, "team_id": s.kept, "invitation_id": s.usedByGhost}),
		line(after, "member_joined", map[string]string{"user_id": s.carol, "team_id": s.kept}),
		line(after, "note_deleted_now", map[string]string{"user_id": s.bob, "note_id": s.note}),
		line(after, "password_changed", map[string]string{"user_id": s.carol}),
		line(after, "account_limit_set", map[string]string{"limit": "7"}),
	}, "\n")

	rep, err := ReplayAudit(ctx, e, strings.NewReader(log), backup)
	if err != nil {
		t.Fatal(err)
	}
	q := func(sql string, args ...any) string {
		var v string
		if err := e.Pool.QueryRow(ctx, sql, args...).Scan(&v); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
		return v
	}
	if q(`SELECT count(*)::text FROM teams WHERE id = $1`, s.gone) != "0" || q(`SELECT count(*)::text FROM teams WHERE id = $1`, s.kept) != "1" {
		t.Error("only the team deleted after the backup is deleted")
	}
	if q(`SELECT role FROM team_members WHERE team_id = $1 AND user_id = $2`, s.kept, s.bob) != "owner" ||
		q(`SELECT count(*)::text FROM team_members WHERE team_id = $1 AND user_id = $2`, s.kept, s.alice) != "0" {
		t.Error("the promotion and the leave are re-applied")
	}
	if q(`SELECT (revoked_at IS NOT NULL)::text FROM invitations WHERE id = $1`, s.pendingInv) != "true" {
		t.Error("the revoked invitation is revoked again")
	}
	// The account that used this code is not in the restored data: the code must still be dead.
	if q(`SELECT (used_at IS NOT NULL OR revoked_at IS NOT NULL)::text FROM invitations WHERE id = $1`, s.usedByGhost) != "true" {
		t.Error("an invitation used after the backup must not work again")
	}
	if q(`SELECT role FROM team_members WHERE team_id = $1 AND user_id = $2`, s.kept, s.carol) != "member" {
		t.Error("a membership made after the backup by an existing account is re-added")
	}
	if q(`SELECT (purged_at IS NOT NULL AND title = '')::text FROM notes WHERE id = $1`, s.note) != "true" {
		t.Error("a note deleted for good after the backup is purged again")
	}
	if q(`SELECT coalesce(password_hash, 'cleared') FROM users WHERE id = $1`, s.carol) != "cleared" {
		t.Error("a password changed after the backup is cleared")
	}
	if q(`SELECT account_limit::text FROM server_settings`) != "7" {
		t.Error("the account limit is set again")
	}
	if q(`SELECT count(*)::text FROM sessions WHERE revoked_at IS NULL`) != "0" {
		t.Error("every session ends after a restore")
	}
	if len(rep.ResetPassword) != 1 || rep.ResetPassword[0] != s.carol || len(rep.Lost) != 1 || !strings.Contains(rep.Lost[0], s.ghost) {
		t.Errorf("report: %+v", rep)
	}
	if rep.Skipped != 2 || rep.Considered != 10 {
		t.Errorf("counts: read %d skipped %d considered %d", rep.Read, rep.Skipped, rep.Considered)
	}
	var out bytes.Buffer
	PrintReplayReport(&out, rep)
	if !strings.Contains(out.String(), "reset-password") {
		t.Errorf("the report must tell the operator to reset passwords:\n%s", out.String())
	}

	// A second run changes nothing.
	again, err := ReplayAudit(ctx, e, strings.NewReader(log), backup)
	if err != nil {
		t.Fatal(err)
	}
	for name, n := range again.Applied {
		if name != "account_limit_set" && n != 0 {
			t.Errorf("second run applied %s %d times", name, n)
		}
	}
}

func TestReplayRefusesToLeaveATeamWithoutAnOwner(t *testing.T) {
	e, _ := newEnv(t)
	authz := permission.New()
	e.Authz, e.Teams = authz, teams.New(e.Pool, authz, nil)
	ctx := context.Background()
	s := seed(t, e)
	// The promotion that made it safe for alice to leave happened to an account that is not in
	// the backup, so the restored team has alice as its only owner and bob as a member.
	log := line(time.Now(), "member_left", map[string]string{"team_id": s.kept, "target_user_id": s.alice})
	if _, err := ReplayAudit(ctx, e, strings.NewReader(log), time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	var owners int
	if err := e.Pool.QueryRow(ctx, `SELECT count(*) FROM team_members WHERE team_id = $1 AND role = 'owner'`, s.kept).Scan(&owners); err != nil || owners != 1 {
		t.Fatalf("the team must keep an owner (bob is promoted): %d %v", owners, err)
	}
}
