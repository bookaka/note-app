//go:build integration

package httpapi_test

import (
	"context"
	"strings"
	"testing"

	"note/api/internal/diagnostics"
)

func TestAnErrorReportIsKeptAndOnlyTheLastTenOfAPerson(t *testing.T) {
	e := newNotesEnv(t)
	send := func(who []string, platform, text string) int {
		return e.client.Do("POST", "/v1/diagnostics", map[string]string{"app": "1.2.3", "platform": platform, "report": text}, who...).Status
	}
	if st := e.client.Do("POST", "/v1/diagnostics", map[string]string{"app": "1", "platform": "web", "report": "x"}).Status; st != 401 {
		t.Fatalf("a report needs a sign-in: %d", st)
	}
	if st := send(e.alice, "tv", "x"); st != 400 {
		t.Fatalf("an unknown platform: %d", st)
	}
	if st := send(e.alice, "web", "  "); st != 400 {
		t.Fatalf("an empty report: %d", st)
	}
	if st := send(e.alice, "android", "App 1.2.3 on android\nTypeError: x is undefined"); st != 204 {
		t.Fatalf("a good report: %d", st)
	}
	svc := diagnostics.New(e.pool)
	list, err := svc.Recent(context.Background(), 50)
	if err != nil || len(list) != 1 || !strings.Contains(list[0].Text, "TypeError") || list[0].Platform != "android" {
		t.Fatalf("stored: %+v %v", list, err)
	}
	// the service keeps the newest ten of a person (the route's hourly limit would stop us sooner)
	bob := e.userID(t, "bob")
	for i := 0; i < 12; i++ {
		r := diagnostics.Report{App: "1", Platform: "web", Text: "report " + string(rune('a'+i))}
		if err := svc.Save(context.Background(), bob, r); err != nil {
			t.Fatal(err)
		}
	}
	all, _ := svc.Recent(context.Background(), 100)
	bobs := 0
	for _, r := range all {
		if strings.HasPrefix(r.Text, "report ") {
			bobs++
		}
	}
	if bobs != diagnostics.KeepPerUser {
		t.Fatalf("a person keeps the newest %d reports: %d", diagnostics.KeepPerUser, bobs)
	}
	if got := all[0].Text; got != "report l" {
		t.Fatalf("the newest first: %q", got)
	}
}
