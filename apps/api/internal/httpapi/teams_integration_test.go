//go:build integration

package httpapi_test

import (
	"context"
	"crypto/rand"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"

	"note/api/internal/apitest"
)

type teamOut struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Role        string `json:"role"`
	MemberCount int    `json:"member_count"`
}

type teamDetailOut struct {
	teamOut
	Members []struct {
		UserID string `json:"user_id"`
		Email  string `json:"email"`
		Role   string `json:"role"`
	} `json:"members"`
}

type inviteOut struct {
	Invitation struct {
		ID string `json:"id"`
	} `json:"invitation"`
	Code string `json:"code"`
}

func newUUID(t *testing.T) string {
	t.Helper()
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func errCode(t *testing.T, resp apitest.Response) string {
	t.Helper()
	var eb errBody
	resp.JSON(t, &eb)
	return eb.Error.Code
}

func (e notesEnv) newTeam(t *testing.T, who []string, name string) string {
	t.Helper()
	id := newUUID(t)
	resp := e.client.Do("POST", "/v1/teams", map[string]string{"id": id, "name": name}, who...)
	if resp.Status != http.StatusCreated {
		t.Fatalf("create team: %d %s", resp.Status, resp.Body)
	}
	return id
}

func (e notesEnv) invite(t *testing.T, who []string, team string) inviteOut {
	t.Helper()
	resp := e.client.Do("POST", "/v1/teams/"+team+"/invitations", nil, who...)
	if resp.Status != http.StatusCreated {
		t.Fatalf("invite: %d %s", resp.Status, resp.Body)
	}
	var out inviteOut
	resp.JSON(t, &out)
	return out
}

func (e notesEnv) team(t *testing.T, who []string, team string) (int, teamDetailOut) {
	t.Helper()
	resp := e.client.Do("GET", "/v1/teams/"+team, nil, who...)
	var d teamDetailOut
	if resp.Status == 200 {
		resp.JSON(t, &d)
	}
	return resp.Status, d
}

func (e notesEnv) accept(code, email string) apitest.Response {
	return e.client.Do("POST", "/v1/invitations/accept", map[string]string{"code": code, "email": email, "password": ownerPassword})
}

func (e notesEnv) setLimit(t *testing.T, n int) {
	t.Helper()
	if err := e.teams.SetAccountLimit(context.Background(), n); err != nil {
		t.Fatal(err)
	}
}

func TestATeamIsCreatedWithTheCallerAsOwnerAndAtMostThreePerCreator(t *testing.T) {
	e := newNotesEnv(t)
	var ids []string
	for i := 0; i < 3; i++ {
		ids = append(ids, e.newTeam(t, e.alice, fmt.Sprintf("Team %d", i)))
	}
	fourth := newUUID(t)
	resp := e.client.Do("POST", "/v1/teams", map[string]string{"id": fourth, "name": "Fourth"}, e.alice...)
	if resp.Status != 409 || errCode(t, resp) != "team_limit_reached" {
		t.Fatalf("fourth team: %d %s", resp.Status, resp.Body)
	}
	// A repeat of a request that succeeded answers the team again and uses no slot.
	resp = e.client.Do("POST", "/v1/teams", map[string]string{"id": ids[0], "name": "Team 0"}, e.alice...)
	var again teamOut
	resp.JSON(t, &again)
	if resp.Status != 200 || again.ID != ids[0] || again.Role != "owner" || again.MemberCount != 1 {
		t.Fatalf("replay: %d %s", resp.Status, resp.Body)
	}
	// The same id with another name, or by someone else, is a conflict.
	if resp := e.client.Do("POST", "/v1/teams", map[string]string{"id": ids[0], "name": "Other"}, e.alice...); resp.Status != 409 || errCode(t, resp) != "conflict" {
		t.Errorf("same id, other name: %d %s", resp.Status, resp.Body)
	}
	if resp := e.client.Do("POST", "/v1/teams", map[string]string{"id": ids[0], "name": "Team 0"}, e.bob...); resp.Status != 409 || errCode(t, resp) != "conflict" {
		t.Errorf("same id, other user: %d %s", resp.Status, resp.Body)
	}
	// A deleted team stops counting.
	if resp := e.client.Do("DELETE", "/v1/teams/"+ids[2], nil, e.alice...); resp.Status != 204 {
		t.Fatalf("delete: %d %s", resp.Status, resp.Body)
	}
	if resp := e.client.Do("POST", "/v1/teams", map[string]string{"id": fourth, "name": "Fourth"}, e.alice...); resp.Status != 201 {
		t.Fatalf("after a delete the limit has room again: %d %s", resp.Status, resp.Body)
	}
	var list struct{ Items []teamOut }
	e.client.Do("GET", "/v1/teams", nil, e.alice...).JSON(t, &list)
	if len(list.Items) != 3 {
		t.Fatalf("alice's teams: %+v", list)
	}
	e.client.Do("GET", "/v1/teams", nil, e.bob...).JSON(t, &list)
	if len(list.Items) != 0 {
		t.Fatalf("bob sees no team: %+v", list)
	}
	// Bad input.
	for _, body := range []map[string]string{{"id": "nope", "name": "x"}, {"id": newUUID(t), "name": " "}, {"id": newUUID(t), "name": strings.Repeat("x", 101)}} {
		if resp := e.client.Do("POST", "/v1/teams", body, e.bob...); resp.Status != 400 {
			t.Errorf("%v: %d", body, resp.Status)
		}
	}
}

func TestAnInvitationCreatesAnAccountOnceAndAnExistingUserJoinsWithoutUsingASlot(t *testing.T) {
	e := newNotesEnv(t)
	team := e.newTeam(t, e.alice, "Writers")
	inv := e.invite(t, e.alice, team)

	resp := e.client.Do("POST", "/v1/invitations/preview", map[string]string{"code": inv.Code})
	var p struct {
		TeamName string `json:"team_name"`
	}
	resp.JSON(t, &p)
	if resp.Status != 200 || p.TeamName != "Writers" {
		t.Fatalf("preview: %d %s", resp.Status, resp.Body)
	}

	resp = e.accept(inv.Code, "carol@example.test")
	if resp.Status != 201 {
		t.Fatalf("accept: %d %s", resp.Status, resp.Body)
	}
	var lo loginOut
	resp.JSON(t, &lo)
	carol := bearer(lo.AccessToken)
	// The new account is signed in and is a member.
	status, d := e.team(t, carol, team)
	if status != 200 || d.Role != "member" || d.MemberCount != 2 || len(d.Members) != 2 || d.Members[0].Role != "owner" {
		t.Fatalf("carol's view: %d %+v", status, d)
	}
	// Single use.
	for _, path := range []string{"/v1/invitations/preview"} {
		if resp := e.client.Do("POST", path, map[string]string{"code": inv.Code}); resp.Status != 404 || errCode(t, resp) != "invitation_invalid" {
			t.Errorf("used code, %s: %d %s", path, resp.Status, resp.Body)
		}
	}
	if resp := e.accept(inv.Code, "dave@example.test"); resp.Status != 404 || errCode(t, resp) != "invitation_invalid" {
		t.Errorf("reused code: %d %s", resp.Status, resp.Body)
	}
	// The account can sign in with the password it chose.
	if resp := login(t, e.authEnv, "carol@example.test", ownerPassword); resp.Status != 200 {
		t.Errorf("carol signs in: %d", resp.Status)
	}

	// An existing user joins with another code; the limit does not apply to memberships.
	e.setLimit(t, 1)
	second := e.invite(t, e.alice, team)
	if resp := e.accept(second.Code, "bob@example.test"); resp.Status != 409 || errCode(t, resp) != "account_exists" {
		t.Errorf("accept with an existing email: %d %s", resp.Status, resp.Body)
	}
	resp = e.client.Do("POST", "/v1/invitations/join", map[string]string{"code": second.Code}, e.bob...)
	if resp.Status != 200 {
		t.Fatalf("bob joins over the account limit: %d %s", resp.Status, resp.Body)
	}
	third := e.invite(t, e.alice, team)
	if resp := e.client.Do("POST", "/v1/invitations/join", map[string]string{"code": third.Code}, e.bob...); resp.Status != 409 || errCode(t, resp) != "already_member" {
		t.Errorf("join twice: %d %s", resp.Status, resp.Body)
	}
	// Refused accepts and joins leave the invitation valid.
	if resp := e.client.Do("POST", "/v1/invitations/preview", map[string]string{"code": third.Code}); resp.Status != 200 {
		t.Errorf("the code survives a refused join: %d", resp.Status)
	}
	// Garbage is answered like any invalid code.
	for _, code := range []string{"", "ni_short", "xx_" + strings.Repeat("a", 43)} {
		if resp := e.client.Do("POST", "/v1/invitations/preview", map[string]string{"code": code}); resp.Status != 404 {
			t.Errorf("code %q: %d", code, resp.Status)
		}
	}
	// The password rule applies.
	if resp := e.client.Do("POST", "/v1/invitations/accept", map[string]string{"code": third.Code, "email": "eve@example.test", "password": "short"}); resp.Status != 400 {
		t.Errorf("short password: %d", resp.Status)
	}
}

func TestExpiredAndRevokedInvitationsAreRefusedAndOnlyOwnersManageThem(t *testing.T) {
	e := newNotesEnv(t)
	team := e.newTeam(t, e.alice, "Ops")
	expired := e.invite(t, e.alice, team)
	if _, err := e.pool.Exec(context.Background(),
		`UPDATE invitations SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE id = $1`, expired.Invitation.ID); err != nil {
		t.Fatal(err)
	}
	if resp := e.accept(expired.Code, "late@example.test"); resp.Status != 404 || errCode(t, resp) != "invitation_invalid" {
		t.Errorf("expired: %d %s", resp.Status, resp.Body)
	}
	revoked := e.invite(t, e.alice, team)
	var list struct {
		Items []struct{ ID string } `json:"items"`
	}
	e.client.Do("GET", "/v1/teams/"+team+"/invitations", nil, e.alice...).JSON(t, &list)
	if len(list.Items) != 1 || list.Items[0].ID != revoked.Invitation.ID {
		t.Fatalf("pending list (the expired one is not listed): %+v", list)
	}
	if resp := e.client.Do("DELETE", "/v1/teams/"+team+"/invitations/"+revoked.Invitation.ID, nil, e.alice...); resp.Status != 204 {
		t.Fatalf("revoke: %d %s", resp.Status, resp.Body)
	}
	if resp := e.client.Do("DELETE", "/v1/teams/"+team+"/invitations/"+revoked.Invitation.ID, nil, e.alice...); resp.Status != 404 {
		t.Errorf("revoke twice: %d", resp.Status)
	}
	if resp := e.client.Do("POST", "/v1/invitations/join", map[string]string{"code": revoked.Code}, e.bob...); resp.Status != 404 || errCode(t, resp) != "invitation_invalid" {
		t.Errorf("revoked: %d %s", resp.Status, resp.Body)
	}
	// A stranger learns nothing; a member is told they are not an owner.
	for _, call := range [][2]string{{"GET", "/v1/teams/" + team}, {"GET", "/v1/teams/" + team + "/invitations"}, {"POST", "/v1/teams/" + team + "/invitations"}, {"DELETE", "/v1/teams/" + team}} {
		if resp := e.client.Do(call[0], call[1], nil, e.bob...); resp.Status != 404 || errCode(t, resp) != "forbidden_or_missing" {
			t.Errorf("stranger %v: %d %s", call, resp.Status, resp.Body)
		}
	}
	join := e.invite(t, e.alice, team)
	e.client.Do("POST", "/v1/invitations/join", map[string]string{"code": join.Code}, e.bob...)
	for _, call := range [][2]string{{"GET", "/v1/teams/" + team + "/invitations"}, {"POST", "/v1/teams/" + team + "/invitations"}, {"DELETE", "/v1/teams/" + team}} {
		if resp := e.client.Do(call[0], call[1], nil, e.bob...); resp.Status != 403 || errCode(t, resp) != "not_owner" {
			t.Errorf("member %v: %d %s", call, resp.Status, resp.Body)
		}
	}
	if resp := e.client.Do("PATCH", "/v1/teams/"+team, map[string]string{"name": "Mine"}, e.bob...); resp.Status != 403 {
		t.Errorf("member renames: %d", resp.Status)
	}
	// The pending cap.
	if _, err := e.pool.Exec(context.Background(),
		`INSERT INTO invitations (team_id, token_hash, created_by, expires_at)
		 SELECT $1::uuid, sha256(gen_random_uuid()::text::bytea), $2::uuid, now() + interval '1 day' FROM generate_series(1, 20)`,
		team, e.userID(t, "boss")); err != nil {
		t.Fatal(err)
	}
	if resp := e.client.Do("POST", "/v1/teams/"+team+"/invitations", nil, e.alice...); resp.Status != 409 || errCode(t, resp) != "invitation_limit_reached" {
		t.Errorf("21st pending invitation: %d %s", resp.Status, resp.Body)
	}
}

func TestTheAccountLimitCountsAccountsAndKeepsTheInvitationOnRefusal(t *testing.T) {
	e := newNotesEnv(t) // two accounts: alice and bob
	team := e.newTeam(t, e.alice, "Limits")
	inv := e.invite(t, e.alice, team)
	e.setLimit(t, 2)
	if resp := e.accept(inv.Code, "carol@example.test"); resp.Status != 409 || errCode(t, resp) != "account_limit_reached" {
		t.Fatalf("at the limit: %d %s", resp.Status, resp.Body)
	}
	var users int
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM users`).Scan(&users); err != nil || users != 2 {
		t.Fatalf("a refused accept created an account: %d %v", users, err)
	}
	// The operator raises the limit: the same code now works.
	e.setLimit(t, 3)
	if resp := e.accept(inv.Code, "carol@example.test"); resp.Status != 201 {
		t.Fatalf("after raising the limit: %d %s", resp.Status, resp.Body)
	}
	// Lowered below the count: existing accounts keep working, no new one.
	e.setLimit(t, 1)
	if resp := login(t, e.authEnv, "carol@example.test", ownerPassword); resp.Status != 200 {
		t.Errorf("existing account after lowering the limit: %d", resp.Status)
	}
	if resp := e.client.Do("GET", "/v1/teams", nil, e.bob...); resp.Status != 200 {
		t.Errorf("bob after lowering: %d", resp.Status)
	}
	next := e.invite(t, e.alice, team)
	if resp := e.accept(next.Code, "dave@example.test"); resp.Status != 409 || errCode(t, resp) != "account_limit_reached" {
		t.Errorf("new account below the limit: %d %s", resp.Status, resp.Body)
	}
	u, err := e.teams.Accounts(context.Background())
	if err != nil || u.Used != 3 || u.Limit != 1 {
		t.Errorf("usage: %+v %v", u, err)
	}
}

func TestConcurrentAcceptsWithOneSlotLeftCreateExactlyOneAccount(t *testing.T) {
	e := newNotesEnv(t)
	team := e.newTeam(t, e.alice, "Race")
	e.setLimit(t, 3) // alice and bob: one slot left
	const n = 6
	codes := make([]string, n)
	for i := range codes {
		codes[i] = e.invite(t, e.alice, team).Code
	}
	statuses := make([]int, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			resp := e.client.DoUnchecked("POST", "/v1/invitations/accept",
				map[string]string{"code": codes[i], "email": fmt.Sprintf("racer%d@example.test", i), "password": ownerPassword})
			statuses[i] = resp.Status
		}(i)
	}
	wg.Wait()
	created, refused := 0, 0
	for _, s := range statuses {
		switch s {
		case 201:
			created++
		case 409:
			refused++
		}
	}
	if created != 1 || refused != n-1 {
		t.Fatalf("statuses %v: want exactly one 201 and the rest 409", statuses)
	}
	var users int
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM users WHERE disabled_at IS NULL`).Scan(&users); err != nil || users != 3 {
		t.Fatalf("accounts: %d %v", users, err)
	}
	var pending int
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM invitations WHERE used_at IS NULL`).Scan(&pending); err != nil || pending != n-1 {
		t.Fatalf("the refused invitations must stay valid: %d pending, %v", pending, err)
	}
}

func TestATeamAlwaysKeepsAnOwner(t *testing.T) {
	e := newNotesEnv(t)
	aliceID, bobID := e.userID(t, "boss"), e.userID(t, "bob")
	team := e.newTeam(t, e.alice, "Owners")
	e.client.Do("POST", "/v1/invitations/join", map[string]string{"code": e.invite(t, e.alice, team).Code}, e.bob...)

	member := func(user string) string { return "/v1/teams/" + team + "/members/" + user }
	if resp := e.client.Do("DELETE", member(aliceID), nil, e.alice...); resp.Status != 409 || errCode(t, resp) != "last_owner" {
		t.Errorf("last owner leaves: %d %s", resp.Status, resp.Body)
	}
	if resp := e.client.Do("PATCH", member(aliceID), map[string]string{"role": "member"}, e.alice...); resp.Status != 409 || errCode(t, resp) != "last_owner" {
		t.Errorf("last owner demotes themself: %d %s", resp.Status, resp.Body)
	}
	if resp := e.client.Do("DELETE", member(aliceID), nil, e.bob...); resp.Status != 403 || errCode(t, resp) != "not_owner" {
		t.Errorf("member removes the owner: %d %s", resp.Status, resp.Body)
	}
	if resp := e.client.Do("PATCH", member(bobID), map[string]string{"role": "admin"}, e.alice...); resp.Status != 400 {
		t.Errorf("unknown role: %d", resp.Status)
	}
	resp := e.client.Do("PATCH", member(bobID), map[string]string{"role": "owner"}, e.alice...)
	if resp.Status != 200 {
		t.Fatalf("promote: %d %s", resp.Status, resp.Body)
	}

	// Two owners demote each other at the same moment: at least one owner remains.
	var wg sync.WaitGroup
	for _, pair := range []struct {
		who    []string
		target string
	}{{e.alice, bobID}, {e.bob, aliceID}} {
		wg.Add(1)
		go func(who []string, target string) {
			defer wg.Done()
			e.client.DoUnchecked("PATCH", member(target), map[string]string{"role": "member"}, who...)
		}(pair.who, pair.target)
	}
	wg.Wait()
	var owners int
	if err := e.pool.QueryRow(context.Background(), `SELECT count(*) FROM team_members WHERE team_id = $1 AND role = 'owner'`, team).Scan(&owners); err != nil || owners != 1 {
		t.Fatalf("owners after concurrent demotes: %d %v", owners, err)
	}
	// Make both owners again, then the owner removes the other owner, who is then gone.
	var remaining string
	if err := e.pool.QueryRow(context.Background(), `SELECT user_id::text FROM team_members WHERE team_id = $1 AND role = 'owner'`, team).Scan(&remaining); err != nil {
		t.Fatal(err)
	}
	ownerTok, otherID := e.alice, bobID
	if remaining == bobID {
		ownerTok, otherID = e.bob, aliceID
	}
	if resp := e.client.Do("DELETE", member(otherID), nil, ownerTok...); resp.Status != 204 {
		t.Fatalf("owner removes a member: %d %s", resp.Status, resp.Body)
	}
	if resp := e.client.Do("DELETE", member(otherID), nil, ownerTok...); resp.Status != 404 {
		t.Errorf("remove twice: %d", resp.Status)
	}
	// A member leaves on their own.
	carolTok := func() []string {
		resp := e.accept(e.invite(t, ownerTok, team).Code, "carol@example.test")
		var lo loginOut
		resp.JSON(t, &lo)
		return bearer(lo.AccessToken)
	}()
	var carolID string
	if err := e.pool.QueryRow(context.Background(), `SELECT id::text FROM users WHERE email = 'carol@example.test'`).Scan(&carolID); err != nil {
		t.Fatal(err)
	}
	if resp := e.client.Do("DELETE", member(carolID), nil, carolTok...); resp.Status != 204 {
		t.Fatalf("leave: %d %s", resp.Status, resp.Body)
	}
	if status, _ := e.team(t, carolTok, team); status != 404 {
		t.Errorf("after leaving: %d", status)
	}
}

func TestDeletingATeamEndsMembershipsAndInvitationsButKeepsNotes(t *testing.T) {
	e := newNotesEnv(t)
	team := e.newTeam(t, e.alice, "Gone")
	e.client.Do("POST", "/v1/invitations/join", map[string]string{"code": e.invite(t, e.alice, team).Code}, e.bob...)
	pending := e.invite(t, e.alice, team)
	e.create(t, e.bob, noteA)
	if resp := e.client.Do("DELETE", "/v1/teams/"+team, nil, e.alice...); resp.Status != 204 {
		t.Fatalf("delete: %d %s", resp.Status, resp.Body)
	}
	if status, _ := e.team(t, e.bob, team); status != 404 {
		t.Errorf("bob after delete: %d", status)
	}
	if resp := e.client.Do("POST", "/v1/invitations/preview", map[string]string{"code": pending.Code}); resp.Status != 404 {
		t.Errorf("code of a deleted team: %d", resp.Status)
	}
	var list struct {
		Items []struct{ ID string } `json:"items"`
	}
	e.client.Do("GET", "/v1/notes", nil, e.bob...).JSON(t, &list)
	if len(list.Items) != 1 {
		t.Errorf("bob's note must stay: %+v", list)
	}
	if !strings.Contains(e.auditOut.String(), `"audit_event":"team_deleted"`) {
		t.Error("team deletion is not audited")
	}
}

func TestRemovingAnAccountHandsOverOwnershipAndFreesASlot(t *testing.T) {
	e := newNotesEnv(t)
	ctx := context.Background()
	aliceID, bobID := e.userID(t, "boss"), e.userID(t, "bob")
	shared := e.newTeam(t, e.alice, "Shared")
	alone := e.newTeam(t, e.alice, "Alone")
	e.client.Do("POST", "/v1/invitations/join", map[string]string{"code": e.invite(t, e.alice, shared).Code}, e.bob...)
	before, _ := e.teams.Accounts(ctx)

	rep, err := e.teams.RemoveAccount(ctx, aliceID)
	if err != nil {
		t.Fatal(err)
	}
	if rep.Promoted[shared] != bobID || len(rep.TeamsDeleted) != 1 || rep.TeamsDeleted[0] != alone {
		t.Fatalf("report: %+v", rep)
	}
	status, d := e.team(t, e.bob, shared)
	if status != 200 || d.Role != "owner" || d.MemberCount != 1 {
		t.Errorf("bob now owns the shared team: %d %+v", status, d)
	}
	if resp := e.client.Do("GET", "/v1/teams", nil, e.alice...); resp.Status != 401 {
		t.Errorf("the removed account's session must end: %d", resp.Status)
	}
	if resp := login(t, e.authEnv, "owner@example.test", ownerPassword); resp.Status != 401 {
		t.Errorf("the removed account cannot sign in: %d", resp.Status)
	}
	after, _ := e.teams.Accounts(ctx)
	if after.Used != before.Used-1 {
		t.Errorf("a slot must be freed: %+v -> %+v", before, after)
	}
	if _, err := e.teams.RemoveAccount(ctx, aliceID); err == nil {
		t.Error("removing twice must fail")
	}
}
