package permission

import (
	"errors"
	"testing"
)

func TestTeamDecisionTable(t *testing.T) {
	for _, tc := range []struct {
		role   string
		action TeamAction
		want   error
	}{
		{RoleOwner, TeamView, nil},
		{RoleOwner, TeamManage, nil},
		{RoleOwner, TeamLeave, nil},
		{RoleMember, TeamView, nil},
		{RoleMember, TeamLeave, nil},
		{RoleMember, TeamManage, ErrNotOwner},
		// A non-member learns nothing, whatever it asks for.
		{"", TeamView, ErrForbiddenOrMissing},
		{"", TeamManage, ErrForbiddenOrMissing},
		{"", TeamLeave, ErrForbiddenOrMissing},
		// Unknown roles and actions are denied; the operator action is never decided for a user.
		{"admin", TeamManage, ErrForbiddenOrMissing},
		{RoleOwner, TeamMaintain, ErrForbiddenOrMissing},
		{RoleOwner, TeamAction(""), ErrForbiddenOrMissing},
		{RoleOwner, TeamAction("share"), ErrForbiddenOrMissing},
	} {
		t.Run(tc.role+"/"+string(tc.action), func(t *testing.T) {
			if got := DecideTeam(tc.role, tc.action); !errors.Is(got, tc.want) && !(got == nil && tc.want == nil) {
				t.Errorf("DecideTeam = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestTheZeroTeamGrantHasNoAuthority(t *testing.T) {
	var g TeamGranted
	if g.Valid() || g.Is(TeamView) || g.Is(TeamManage) || g.Is(TeamMaintain) || g.HeldBy(nil) {
		t.Error("the zero TeamGranted must be valid for nothing")
	}
	if g.TeamID() != "" || g.Actor() != "" || g.Role() != "" {
		t.Error("the zero TeamGranted must carry nothing")
	}
}
