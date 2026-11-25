package httpapi

import (
	"context"
	"testing"
	"time"

	"note/api/internal/apitest"
	"note/api/internal/oauth"
)

type fakeGrants struct {
	revoked []string
}

func (f *fakeGrants) Grants(_ context.Context, user string) ([]oauth.Grant, error) {
	if user != "user-1" {
		return nil, nil
	}
	used := time.Date(2026, 11, 25, 9, 0, 0, 0, time.UTC)
	return []oauth.Grant{{ID: "6f9619ff-8b86-d011-b42d-00c04fc964ff", ClientName: "Claude", Scope: []string{"notes:read", "notes:write"},
		CreatedAt: used.Add(-time.Hour), LastUsedAt: &used}}, nil
}

func (f *fakeGrants) Revoke(_ context.Context, user, id string) error {
	if user != "user-1" {
		return oauth.ErrNotFound
	}
	f.revoked = append(f.revoked, id)
	return nil
}

func TestConnectedAppsListAndRevoke(t *testing.T) {
	grants := &fakeGrants{}
	env := newEnv(t, func(d *Deps) { d.Agents = grants })
	c := apitest.New(t, env.engine)
	auth := []string{"Authorization", "Bearer " + env.good}
	r := c.Do("GET", "/v1/me/connections", nil, auth...)
	var out struct {
		Items []struct {
			ID         string   `json:"id"`
			ClientName string   `json:"client_name"`
			Scopes     []string `json:"scopes"`
		}
	}
	r.JSON(t, &out)
	if r.Status != 200 || len(out.Items) != 1 || out.Items[0].ClientName != "Claude" || len(out.Items[0].Scopes) != 2 {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
	if r := c.Do("DELETE", "/v1/me/connections/6f9619ff-8b86-d011-b42d-00c04fc964ff", nil, auth...); r.Status != 204 || len(grants.revoked) != 1 {
		t.Fatalf("revoke: %d %v", r.Status, grants.revoked)
	}
	// without a sign-in neither works
	if r := c.DoUnchecked("GET", "/v1/me/connections", nil); r.Status != 401 {
		t.Errorf("list without a token: %d", r.Status)
	}
	if r := c.DoUnchecked("DELETE", "/v1/me/connections/6f9619ff-8b86-d011-b42d-00c04fc964ff", nil); r.Status != 401 {
		t.Errorf("revoke without a token: %d", r.Status)
	}
}

func TestRevokingSomeoneElsesConnectionLooksLikeAnEndedOne(t *testing.T) {
	env := newEnv(t, nil) // noGrants: every revoke is "not found"
	c := apitest.New(t, env.engine)
	if r := c.Do("DELETE", "/v1/me/connections/6f9619ff-8b86-d011-b42d-00c04fc964ff", nil, "Authorization", "Bearer "+env.good); r.Status != 204 {
		t.Fatalf("%d %s", r.Status, r.Body)
	}
}
