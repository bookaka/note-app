//go:build integration

package httpapi_test

import (
	"context"
	"net/http"
	"testing"
)

type sharesEnv struct {
	notesEnv
	carol                   []string
	aliceID, bobID, carolID string
	team                    string
}

// newSharesEnv: alice (owner of team "Crew"), bob and carol members.
func newSharesEnv(t *testing.T) sharesEnv {
	t.Helper()
	e := newNotesEnv(t)
	addUser(t, e.pool, "carol@example.test", "carol", ownerPassword, false)
	s := sharesEnv{notesEnv: e, carol: tokenFor(t, e.authEnv, "carol@example.test", ownerPassword),
		aliceID: e.userID(t, "boss"), bobID: e.userID(t, "bob"), carolID: e.userID(t, "carol")}
	s.team = e.newTeam(t, e.alice, "Crew")
	for _, who := range [][]string{e.bob, s.carol} {
		if resp := e.client.Do("POST", "/v1/invitations/join", map[string]string{"code": e.invite(t, e.alice, s.team).Code}, who...); resp.Status != 200 {
			t.Fatalf("join: %d %s", resp.Status, resp.Body)
		}
	}
	return s
}

func (s sharesEnv) share(t *testing.T, who []string, note, user, team string) (int, string) {
	t.Helper()
	resp := s.client.Do("POST", "/v1/notes/"+note+"/shares", map[string]string{"user_id": user, "team_id": team}, who...)
	if resp.Status >= 300 {
		return resp.Status, errCode(t, resp)
	}
	return resp.Status, ""
}

type feedOut struct {
	Changes []struct {
		Kind   string `json:"kind"`
		NoteID string `json:"note_id"`
		Note   *struct {
			Title    string  `json:"title"`
			OwnerID  string  `json:"owner_id"`
			Access   string  `json:"access"`
			FolderID *string `json:"folder_id"`
		} `json:"note"`
	} `json:"changes"`
}

func (s sharesEnv) feed(t *testing.T, who []string) feedOut {
	t.Helper()
	resp := s.client.Do("GET", "/v1/changes?cursor=0&limit=200", nil, who...)
	if resp.Status != 200 {
		t.Fatalf("feed: %d %s", resp.Status, resp.Body)
	}
	var f feedOut
	resp.JSON(t, &f)
	return f
}

// lastKind is the kind of the last feed row about note, or "".
func (f feedOut) lastKind(note string) string {
	k := ""
	for _, c := range f.Changes {
		if c.NoteID == note {
			k = c.Kind
		}
	}
	return k
}

func (s sharesEnv) listed(t *testing.T, who []string, note string) (bool, string) {
	t.Helper()
	var list struct {
		Items []struct {
			ID       string  `json:"id"`
			Access   string  `json:"access"`
			OwnerID  string  `json:"owner_id"`
			FolderID *string `json:"folder_id"`
		} `json:"items"`
	}
	s.client.Do("GET", "/v1/notes", nil, who...).JSON(t, &list)
	for _, n := range list.Items {
		if n.ID == note {
			return true, n.Access
		}
	}
	return false, ""
}

func (s sharesEnv) readDoc(who []string, note string) int {
	return s.client.Do("GET", "/v1/notes/"+note+"/doc", nil, who...).Status
}

func (s sharesEnv) patchTitle(who []string, note, title string) int {
	return s.client.Do("PATCH", "/v1/notes/"+note, map[string]any{"base_version": 1, "title": title}, who...).Status
}

func TestARecipientReadsAndEditsButOnlyTheOwnerManagesTheNote(t *testing.T) {
	s := newSharesEnv(t)
	folder := newUUID(t)
	if resp := s.client.Do("POST", "/v1/folders", map[string]any{"id": folder, "name": "Private"}, s.alice...); resp.Status != 201 {
		t.Fatalf("folder: %d %s", resp.Status, resp.Body)
	}
	resp := s.client.Do("POST", "/v1/notes", map[string]any{"id": noteA, "title": "plan", "folder_id": folder, "tags": []string{"q4"}}, s.alice...)
	if resp.Status != 201 {
		t.Fatalf("create: %d %s", resp.Status, resp.Body)
	}
	if st, code := s.share(t, s.alice, noteA, s.bobID, s.team); st != 201 {
		t.Fatalf("share: %d %s", st, code)
	}
	if st, _ := s.share(t, s.alice, noteA, s.bobID, s.team); st != 200 {
		t.Errorf("sharing again answers the existing share: %d", st)
	}

	// Bob sees it as shared, without alice's folder.
	if ok, access := s.listed(t, s.bob, noteA); !ok || access != "shared" {
		t.Fatalf("bob's list: %v %q", ok, access)
	}
	f := s.feed(t, s.bob)
	if f.lastKind(noteA) != "upsert" {
		t.Fatalf("bob's feed must announce the share: %+v", f)
	}
	for _, c := range f.Changes {
		if c.NoteID == noteA && c.Note != nil && (c.Note.FolderID != nil || c.Note.OwnerID != s.aliceID || c.Note.Access != "shared") {
			t.Errorf("bob must not see alice's folder: %+v", c.Note)
		}
	}
	if st := s.readDoc(s.bob, noteA); st != 200 {
		t.Errorf("bob reads the body: %d", st)
	}
	if st := s.patchTitle(s.bob, noteA, "plan v2"); st != 200 {
		t.Errorf("bob changes the title: %d", st)
	}
	// Alice's devices learn about bob's edit.
	if s.feed(t, s.alice).lastKind(noteA) != "upsert" {
		t.Error("alice's feed must carry bob's edit")
	}

	// Owner-only actions are refused with not_owner; carol (no share) learns nothing.
	for _, call := range []struct {
		method, path string
		body         any
	}{
		{"PATCH", "/v1/notes/" + noteA, map[string]any{"base_version": 1, "tags": []string{"mine"}}},
		{"PATCH", "/v1/notes/" + noteA, map[string]any{"base_version": 1, "folder_id": nil}},
		{"DELETE", "/v1/notes/" + noteA, nil},
		{"DELETE", "/v1/notes/" + noteA + "/permanent", nil},
		{"GET", "/v1/notes/" + noteA + "/shares", nil},
		{"POST", "/v1/notes/" + noteA + "/shares", map[string]string{"user_id": s.carolID, "team_id": s.team}},
	} {
		resp := s.client.Do(call.method, call.path, call.body, s.bob...)
		if resp.Status != 403 || errCode(t, resp) != "not_owner" {
			t.Errorf("bob %s %s: %d %s", call.method, call.path, resp.Status, resp.Body)
		}
	}
	if st := s.readDoc(s.carol, noteA); st != 404 {
		t.Errorf("carol reads: %d", st)
	}
	if ok, _ := s.listed(t, s.carol, noteA); ok {
		t.Error("carol must not list the note")
	}

	var shares struct {
		Items []struct {
			RecipientEmail string `json:"recipient_email"`
			TeamName       string `json:"team_name"`
		} `json:"items"`
	}
	s.client.Do("GET", "/v1/notes/"+noteA+"/shares", nil, s.alice...).JSON(t, &shares)
	if len(shares.Items) != 1 || shares.Items[0].RecipientEmail != "bob@example.test" || shares.Items[0].TeamName != "Crew" {
		t.Errorf("shares: %+v", shares)
	}
}

func TestRevokingOrLeavingEndsAccessAtOnceAndTellsTheRecipient(t *testing.T) {
	s := newSharesEnv(t)
	s.create(t, s.alice, noteA)
	s.share(t, s.alice, noteA, s.bobID, s.team)
	if resp := s.client.Do("DELETE", "/v1/notes/"+noteA+"/shares/"+s.bobID, nil, s.alice...); resp.Status != 204 {
		t.Fatalf("revoke: %d %s", resp.Status, resp.Body)
	}
	if st := s.readDoc(s.bob, noteA); st != 404 {
		t.Errorf("read after revoke: %d", st)
	}
	if st := s.patchTitle(s.bob, noteA, "x"); st != 404 {
		t.Errorf("patch after revoke: %d", st)
	}
	if s.feed(t, s.bob).lastKind(noteA) != "revoked" {
		t.Error("bob's feed must say revoked")
	}
	if ok, _ := s.listed(t, s.bob, noteA); ok {
		t.Error("a revoked note must not be listed")
	}
	// A re-share is a fresh row; then bob leaves on his own.
	s.share(t, s.alice, noteA, s.bobID, s.team)
	if s.feed(t, s.bob).lastKind(noteA) != "upsert" {
		t.Error("a re-share must reach bob's feed again")
	}
	if resp := s.client.Do("DELETE", "/v1/notes/"+noteA+"/shares/"+s.bobID, nil, s.bob...); resp.Status != 204 {
		t.Fatalf("leave: %d %s", resp.Status, resp.Body)
	}
	if st := s.readDoc(s.bob, noteA); st != 404 {
		t.Errorf("read after leaving: %d", st)
	}
	if st := s.readDoc(s.alice, noteA); st != 200 {
		t.Errorf("the owner keeps the note: %d", st)
	}
	if resp := s.client.Do("DELETE", "/v1/notes/"+noteA+"/shares/"+s.bobID, nil, s.bob...); resp.Status != 404 {
		t.Errorf("leave twice: %d", resp.Status)
	}
	// The owner cannot "leave" their own note.
	if resp := s.client.Do("DELETE", "/v1/notes/"+noteA+"/shares/"+s.aliceID, nil, s.alice...); resp.Status != 404 {
		t.Errorf("owner leaves own note: %d", resp.Status)
	}
}

func TestAShareNeedsBothInTheTeamAndEndsWithTheMembershipInBothDirections(t *testing.T) {
	s := newSharesEnv(t)
	ctx := context.Background()
	s.create(t, s.alice, noteA)
	s.create(t, s.bob, noteB)
	outsider := addUser(t, s.pool, "dave@example.test", "dave", ownerPassword, false)
	if st, code := s.share(t, s.alice, noteA, outsider, s.team); st != 409 || code != "share_unavailable" {
		t.Errorf("share with an outsider: %d %s", st, code)
	}
	if st, code := s.share(t, s.alice, noteA, s.aliceID, s.team); st != 409 || code != "share_unavailable" {
		t.Errorf("share with yourself: %d %s", st, code)
	}
	if st, code := s.share(t, s.alice, noteA, s.bobID, newUUID(t)); st != 409 || code != "share_unavailable" {
		t.Errorf("share through a team you are not in: %d %s", st, code)
	}
	s.share(t, s.alice, noteA, s.bobID, s.team) // received by bob
	s.share(t, s.bob, noteB, s.carolID, s.team) // given by bob

	// The removal preview, as the team owner: alice owns noteA (title shown), noteB is between bob
	// and carol (no title for alice).
	var prev struct {
		Items []struct {
			NoteID string  `json:"note_id"`
			Title  *string `json:"title"`
		} `json:"items"`
	}
	resp := s.client.Do("GET", "/v1/teams/"+s.team+"/members/"+s.bobID+"/shares", nil, s.alice...)
	resp.JSON(t, &prev)
	if resp.Status != 200 || len(prev.Items) != 2 {
		t.Fatalf("preview: %d %s", resp.Status, resp.Body)
	}
	for _, it := range prev.Items {
		if (it.NoteID == noteA) != (it.Title != nil) {
			t.Errorf("preview titles: %+v", it)
		}
	}
	if resp := s.client.Do("GET", "/v1/teams/"+s.team+"/members/"+s.bobID+"/shares", nil, s.carol...); resp.Status != 403 {
		t.Errorf("a member previews someone else's removal: %d", resp.Status)
	}

	// Bob is removed: both directions end.
	if resp := s.client.Do("DELETE", "/v1/teams/"+s.team+"/members/"+s.bobID, nil, s.alice...); resp.Status != 204 {
		t.Fatalf("remove bob: %d %s", resp.Status, resp.Body)
	}
	if st := s.readDoc(s.bob, noteA); st != 404 {
		t.Errorf("bob still reads alice's note: %d", st)
	}
	if st := s.readDoc(s.carol, noteB); st != 404 {
		t.Errorf("carol still reads bob's note: %d", st)
	}
	if s.feed(t, s.carol).lastKind(noteB) != "revoked" || s.feed(t, s.bob).lastKind(noteA) != "revoked" {
		t.Error("both recipients must get a revoked row")
	}
	var n int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM shares`).Scan(&n); err != nil || n != 0 {
		t.Errorf("shares left: %d %v", n, err)
	}

	// Alice can share again through another team they both belong to.
	other := s.newTeam(t, s.alice, "Other")
	s.client.Do("POST", "/v1/invitations/join", map[string]string{"code": s.invite(t, s.alice, other).Code}, s.bob...)
	if st, _ := s.share(t, s.alice, noteA, s.bobID, other); st != 201 {
		t.Fatalf("re-share through another team: %d", st)
	}
	if st := s.readDoc(s.bob, noteA); st != 200 {
		t.Errorf("bob reads again: %d", st)
	}
	// Deleting that team ends it too.
	if resp := s.client.Do("DELETE", "/v1/teams/"+other, nil, s.alice...); resp.Status != 204 {
		t.Fatalf("delete team: %d", resp.Status)
	}
	if st := s.readDoc(s.bob, noteA); st != 404 {
		t.Errorf("after the team is deleted: %d", st)
	}
	if st := s.readDoc(s.alice, noteA); st != 200 {
		t.Errorf("notes stay with their owners: %d", st)
	}
}

func TestAShareThatOutlivesItsTeamGrantsNothing(t *testing.T) {
	// Defense in depth (S2): a share row whose membership ended without the row being removed (for
	// example a hand edit) grants no access.
	s := newSharesEnv(t)
	s.create(t, s.alice, noteA)
	s.share(t, s.alice, noteA, s.bobID, s.team)
	if _, err := s.pool.Exec(context.Background(), `DELETE FROM team_members WHERE user_id = $1`, s.bobID); err != nil {
		t.Fatal(err)
	}
	if st := s.readDoc(s.bob, noteA); st != 404 {
		t.Errorf("read through a stale share: %d", st)
	}
	if ok, _ := s.listed(t, s.bob, noteA); ok {
		t.Error("a stale share must not list the note")
	}
}

func TestAccountRemovalEndsTheSharesItWasPartOf(t *testing.T) {
	s := newSharesEnv(t)
	s.create(t, s.bob, noteB)
	s.share(t, s.bob, noteB, s.carolID, s.team)
	if _, err := s.teams.RemoveAccount(context.Background(), s.bobID); err != nil {
		t.Fatal(err)
	}
	if st := s.readDoc(s.carol, noteB); st != 404 {
		t.Errorf("carol after bob's removal: %d", st)
	}
	if s.feed(t, s.carol).lastKind(noteB) != "revoked" {
		t.Error("carol's feed must say revoked")
	}
}

func TestADeletedSharedNoteIsHiddenARecipientEditBecomesTheirCopyAndPurgeEndsTheShare(t *testing.T) {
	s := newSharesEnv(t)
	ctx := context.Background()
	s.create(t, s.alice, noteA)
	s.share(t, s.alice, noteA, s.bobID, s.team)
	if resp := s.client.Do("DELETE", "/v1/notes/"+noteA, nil, s.alice...); resp.Status != 200 {
		t.Fatalf("delete: %d %s", resp.Status, resp.Body)
	}
	if s.feed(t, s.bob).lastKind(noteA) != "tombstone" {
		t.Error("bob must get the tombstone")
	}
	if ok, _ := s.listed(t, s.bob, noteA); ok {
		t.Error("a deleted note is not listed for bob")
	}
	// Bob's edit after the delete is kept in bob's own recovered copy; alice gets a notice.
	resp := s.client.Do("PATCH", "/v1/notes/"+noteA, map[string]any{"base_version": 1, "title": "late edit"}, s.bob...)
	var eb struct {
		Error struct {
			Code            string `json:"code"`
			RecoveredNoteID string `json:"recovered_note_id"`
		} `json:"error"`
	}
	resp.JSON(t, &eb)
	if resp.Status != http.StatusConflict || eb.Error.Code != "note_deleted" || eb.Error.RecoveredNoteID == "" {
		t.Fatalf("recipient edit to a deleted note: %d %s", resp.Status, resp.Body)
	}
	var owner string
	if err := s.pool.QueryRow(ctx, `SELECT owner_id::text FROM notes WHERE id = $1`, eb.Error.RecoveredNoteID).Scan(&owner); err != nil || owner != s.bobID {
		t.Errorf("the copy belongs to bob: %q %v", owner, err)
	}
	var notices int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM notices WHERE user_id = $1 AND note_id = $2`, s.aliceID, noteA).Scan(&notices); err != nil || notices != 1 {
		t.Errorf("alice's notice: %d %v", notices, err)
	}
	// Restore shows it again with its share.
	if resp := s.client.Do("POST", "/v1/notes/"+noteA+"/restore", nil, s.alice...); resp.Status != 200 {
		t.Fatalf("restore: %d %s", resp.Status, resp.Body)
	}
	if st := s.readDoc(s.bob, noteA); st != 200 {
		t.Errorf("bob after restore: %d", st)
	}
	// Purge ends the share; bob's devices hear "purged".
	if resp := s.client.Do("DELETE", "/v1/notes/"+noteA+"/permanent", nil, s.alice...); resp.Status != 204 {
		t.Fatalf("purge: %d %s", resp.Status, resp.Body)
	}
	if s.feed(t, s.bob).lastKind(noteA) != "purged" {
		t.Error("bob must hear about the purge")
	}
	var n int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM shares WHERE note_id = $1`, noteA).Scan(&n); err != nil || n != 0 {
		t.Errorf("shares after purge: %d %v", n, err)
	}
}
