package permission

import (
	"errors"
	"testing"
)

const (
	owner    = "11111111-1111-4111-8111-111111111111"
	stranger = "22222222-2222-4222-8222-222222222222"
)

type state struct {
	exists, deleted, purged bool
	owner                   string
}

func TestDecisionTable(t *testing.T) {
	live := state{exists: true, owner: owner}
	deleted := state{exists: true, owner: owner, deleted: true}
	purged := state{exists: true, owner: owner, deleted: true, purged: true}
	missing := state{}
	for _, tc := range []struct {
		name   string
		actor  string
		s      state
		action Action
		want   error
	}{
		{"owner reads a live note", owner, live, Read, nil},
		{"owner writes a live note", owner, live, Write, nil},
		{"owner soft-deletes a live note", owner, live, Delete, nil},
		{"owner restores a live note (the service decides it is a no-op)", owner, live, Restore, nil},
		{"owner purges a live note", owner, live, Purge, nil},

		{"read of a deleted note", owner, deleted, Read, ErrDeleted},
		{"write to a deleted note", owner, deleted, Write, ErrDeleted},
		{"soft delete of a deleted note", owner, deleted, Delete, ErrDeleted},
		{"restore of a deleted note", owner, deleted, Restore, nil},
		{"delete now of a deleted note", owner, deleted, Purge, nil},

		{"read of a purged note", owner, purged, Read, ErrPurged},
		{"write to a purged note", owner, purged, Write, ErrPurged},
		{"delete of a purged note", owner, purged, Delete, ErrPurged},
		{"restore of a purged note", owner, purged, Restore, ErrPurged},
		{"purge of a purged note", owner, purged, Purge, ErrPurged},

		// A stranger learns nothing: not that the note exists, is deleted or was purged.
		{"stranger reads a live note", stranger, live, Read, ErrForbiddenOrMissing},
		{"stranger writes a live note", stranger, live, Write, ErrForbiddenOrMissing},
		{"stranger purges a live note", stranger, live, Purge, ErrForbiddenOrMissing},
		{"stranger reads a deleted note", stranger, deleted, Read, ErrForbiddenOrMissing},
		{"stranger restores a deleted note", stranger, deleted, Restore, ErrForbiddenOrMissing},
		{"stranger writes to a purged note", stranger, purged, Write, ErrForbiddenOrMissing},
		{"stranger purges a purged note", stranger, purged, Purge, ErrForbiddenOrMissing},

		{"owner reads a note that does not exist", owner, missing, Read, ErrForbiddenOrMissing},
		{"anyone writes a note that does not exist", stranger, missing, Write, ErrForbiddenOrMissing},

		{"an empty actor", "", live, Read, ErrForbiddenOrMissing},
		{"an unknown action is denied", owner, live, Action("share"), ErrForbiddenOrMissing},
		{"the zero action is denied", owner, live, Action(""), ErrForbiddenOrMissing},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := decide(tc.actor, tc.s.owner, tc.s.exists, tc.s.deleted, tc.s.purged, tc.action)
			if !errors.Is(got, tc.want) && !(got == nil && tc.want == nil) {
				t.Errorf("decide = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestAStrangerGetsTheSameErrorValueForEveryHiddenState(t *testing.T) {
	var first error
	for _, s := range []state{
		{}, {exists: true, owner: owner},
		{exists: true, owner: owner, deleted: true},
		{exists: true, owner: owner, deleted: true, purged: true},
	} {
		err := decide(stranger, s.owner, s.exists, s.deleted, s.purged, Read)
		if err == nil {
			t.Fatal("a stranger must never be granted access")
		}
		if first == nil {
			first = err
		} else if err != first {
			t.Errorf("error values differ: %v vs %v: a stranger could tell the states apart", err, first)
		}
	}
}

func TestTheZeroGrantIsNotValidAndHasNoAuthority(t *testing.T) {
	var g Granted
	if g.Valid() {
		t.Error("the zero Granted must not be valid")
	}
	if g.NoteID() != "" || g.Actor() != "" || g.Version() != 0 || g.Deleted() {
		t.Error("the zero Granted must carry nothing")
	}
}

func TestScopeFor(t *testing.T) {
	s, err := ScopeFor(owner)
	if err != nil || !s.Valid() || s.Actor() != owner {
		t.Errorf("a valid actor gets a scope: %v %v", s, err)
	}
	upper, err := ScopeFor("11111111-1111-4111-8111-11111111111A")
	if err != nil || upper.Actor() != "11111111-1111-4111-8111-11111111111a" {
		t.Errorf("an actor id is normalised to lower case: %q %v", upper.Actor(), err)
	}
	for _, bad := range []string{"", "nope", owner + "x"} {
		if _, err := ScopeFor(bad); !errors.Is(err, ErrForbiddenOrMissing) {
			t.Errorf("ScopeFor(%q) = %v", bad, err)
		}
	}
	var zero Scope
	if zero.Valid() {
		t.Error("the zero Scope must not be valid")
	}
}

func TestAGrantRecordsItsActionSoAWeakerGrantCannotAuthorizeAStrongerOperation(t *testing.T) {
	read := Granted{ok: true, action: Read}
	if !read.Is(Read) || read.Is(Write) || read.Is(Delete) || read.Is(Purge) || read.Is(Restore) {
		t.Error("a Read grant authorizes Read and nothing else")
	}
	del := Granted{ok: true, action: Delete}
	if del.Is(Purge) {
		t.Error("a Delete grant must not authorize Purge")
	}
	var zero Granted
	if zero.Is(Read) || zero.Is(Write) {
		t.Error("the zero grant authorizes nothing")
	}
	if (Granted{ok: true, action: Write}).Action() != Write {
		t.Error("Action returns the granted action")
	}
}

// The background-job action is never granted through the user path, not even to the owner.
func TestDecideNeverGrantsMaintainToAUser(t *testing.T) {
	owner := "3f2b1c1e-0d7a-4c63-9d57-0f6b2f1a9e11"
	for _, deleted := range []bool{false, true} {
		if err := decide(owner, owner, true, deleted, false, Maintain); err != ErrForbiddenOrMissing {
			t.Errorf("owner asking for Maintain (deleted=%v): %v", deleted, err)
		}
	}
}

// Folders are decided by the same function as notes (a folder is owner-only, with the same deleted
// and purged states); this table runs the whole owner x state x action product for a folder and
// states each expected answer by hand, so a change to decide cannot silently change folders.
func TestFolderDecisionTable(t *testing.T) {
	live := state{exists: true, owner: owner}
	deleted := state{exists: true, owner: owner, deleted: true}
	purged := state{exists: true, owner: owner, deleted: true, purged: true}
	missing := state{}
	actions := []Action{Read, Write, Delete, Restore, Purge}
	for _, tc := range []struct {
		name  string
		actor string
		s     state
		want  map[Action]error // by action, in the order of actions
	}{
		{"owner, live folder", owner, live, map[Action]error{Read: nil, Write: nil, Delete: nil, Restore: nil, Purge: nil}},
		{"owner, deleted folder", owner, deleted, map[Action]error{Read: ErrDeleted, Write: ErrDeleted, Delete: ErrDeleted, Restore: nil, Purge: nil}},
		{"owner, purged folder", owner, purged, map[Action]error{Read: ErrPurged, Write: ErrPurged, Delete: ErrPurged, Restore: ErrPurged, Purge: ErrPurged}},
		{"owner, missing folder", owner, missing, map[Action]error{Read: ErrForbiddenOrMissing, Write: ErrForbiddenOrMissing, Delete: ErrForbiddenOrMissing, Restore: ErrForbiddenOrMissing, Purge: ErrForbiddenOrMissing}},
		{"stranger, live folder", stranger, live, allForbidden},
		{"stranger, deleted folder", stranger, deleted, allForbidden},
		{"stranger, purged folder", stranger, purged, allForbidden},
		{"stranger, missing folder", stranger, missing, allForbidden},
		{"empty actor, live folder", "", live, allForbidden},
	} {
		for _, a := range actions {
			t.Run(tc.name+"/"+string(a), func(t *testing.T) {
				got := decide(tc.actor, tc.s.owner, tc.s.exists, tc.s.deleted, tc.s.purged, a)
				want := tc.want[a]
				if got != want {
					t.Errorf("decide = %v, want %v", got, want)
				}
			})
		}
	}
	// Maintain and unknown actions are never granted to a user, folders included.
	for _, a := range []Action{Maintain, Action("share"), Action("")} {
		if err := decide(owner, owner, true, false, false, a); err != ErrForbiddenOrMissing {
			t.Errorf("owner asking for %q on a live folder: %v", a, err)
		}
	}
}

var allForbidden = map[Action]error{Read: ErrForbiddenOrMissing, Write: ErrForbiddenOrMissing, Delete: ErrForbiddenOrMissing, Restore: ErrForbiddenOrMissing, Purge: ErrForbiddenOrMissing}

func TestTheZeroFolderGrantIsNotValidAndHasNoAuthority(t *testing.T) {
	var g FolderGranted
	if g.Valid() || g.Is(Read) || g.Is(Write) || g.Is(Maintain) || g.HeldBy(nil) {
		t.Error("the zero FolderGranted must be valid for nothing")
	}
	if g.FolderID() != "" || g.Actor() != "" || g.Version() != 0 || g.Deleted() || g.Action() != "" {
		t.Error("the zero FolderGranted must carry nothing")
	}
}

func TestAFolderGrantRecordsItsAction(t *testing.T) {
	read := FolderGranted{ok: true, action: Read}
	if !read.Is(Read) || read.Is(Write) || read.Is(Delete) || read.Is(Purge) || read.Is(Restore) {
		t.Error("a Read folder grant authorizes Read and nothing else")
	}
	if (FolderGranted{ok: true, action: Delete}).Is(Purge) {
		t.Error("a Delete folder grant must not authorize Purge")
	}
	if (FolderGranted{ok: true, action: Write}).Action() != Write {
		t.Error("Action returns the granted action")
	}
}
