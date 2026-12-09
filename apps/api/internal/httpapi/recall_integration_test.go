//go:build integration

package httpapi_test

import (
	"context"
	"testing"
)

type recallOut struct {
	Hits []struct {
		NoteID   string `json:"note_id"`
		Title    string `json:"title"`
		Passages []struct {
			Text string `json:"text"`
		} `json:"passages"`
	} `json:"hits"`
	Mode string `json:"mode"`
	When *struct {
		Label string `json:"label"`
	} `json:"when"`
}

func (s sharesEnv) indexAll(t *testing.T) {
	t.Helper()
	for {
		n, err := s.recallIndex.IndexPending(context.Background(), 50)
		if err != nil {
			t.Fatal(err)
		}
		if n == 0 {
			return
		}
	}
}

func (s sharesEnv) recall(t *testing.T, who []string, body map[string]any) (int, recallOut) {
	t.Helper()
	r := s.client.Do("POST", "/v1/recall", body, who...)
	var out recallOut
	if r.Status == 200 {
		r.JSON(t, &out)
	}
	return r.Status, out
}

func TestAskingYourNotesFindsOwnAndSharedNotesAndNothingElse(t *testing.T) {
	s := newSharesEnv(t)
	mine := newUUID(t)
	s.create(t, s.alice, mine)
	s.client.Do("PATCH", "/v1/notes/"+mine, map[string]any{"base_version": 1, "title": "Thuê nhà của Alice"}, s.alice...)
	shared := newUUID(t)
	s.create(t, s.carol, shared)
	s.client.Do("PATCH", "/v1/notes/"+shared, map[string]any{"base_version": 1, "title": "Thuê xe của Carol"}, s.carol...)
	s.share(t, s.carol, shared, s.aliceID, s.team)
	private := newUUID(t)
	s.create(t, s.bob, private)
	s.client.Do("PATCH", "/v1/notes/"+private, map[string]any{"base_version": 1, "title": "Thuê kho bí mật của Bob"}, s.bob...)
	s.indexAll(t)

	status, out := s.recall(t, s.alice, map[string]any{"question": "tôi ghi gì về thuê", "timezone": "Asia/Ho_Chi_Minh"})
	if status != 200 || out.Mode != "meaning" || out.When != nil {
		t.Fatalf("status %d %+v", status, out)
	}
	got := map[string]bool{}
	for _, h := range out.Hits {
		got[h.NoteID] = true
	}
	if !got[mine] || !got[shared] || got[private] || len(got) != 2 {
		t.Fatalf("alice should see her note and the shared one, not bob's: %+v", out.Hits)
	}
	// bob sees his own note only: carol shared hers with alice, not with him
	if _, bobSees := s.recall(t, s.bob, map[string]any{"question": "thuê"}); len(bobSees.Hits) != 1 || bobSees.Hits[0].NoteID != private {
		t.Fatalf("bob: %+v", bobSees.Hits)
	}

	// a time in the question is understood and narrows the search: nothing was edited last week
	status, out = s.recall(t, s.alice, map[string]any{"question": "tuần trước tôi ghi gì về thuê", "timezone": "Asia/Ho_Chi_Minh"})
	if status != 200 || out.When == nil || out.When.Label != "tuần trước" || len(out.Hits) != 0 {
		t.Fatalf("last week: %d %+v", status, out)
	}
}

func TestAskingYourNotesRefusesBadQuestions(t *testing.T) {
	s := newSharesEnv(t)
	for _, body := range []map[string]any{
		{"question": ""},
		{"question": "   "},
		{"question": "x", "limit": 99},
	} {
		if r := s.client.Do("POST", "/v1/recall", body, s.alice...); r.Status != 400 {
			t.Errorf("%v: %d %s", body, r.Status, r.Body)
		}
	}
	if r := s.client.Do("POST", "/v1/recall", map[string]any{"question": "x"}); r.Status != 401 {
		t.Errorf("without a token: %d", r.Status)
	}
}
