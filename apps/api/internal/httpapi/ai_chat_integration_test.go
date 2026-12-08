//go:build integration

package httpapi_test

import (
	"strings"
	"testing"
)

type chatOut struct {
	Found  bool `json:"found"`
	Points []struct {
		Text    string `json:"text"`
		Quote   string `json:"quote"`
		Sources []int  `json:"sources"`
	} `json:"points"`
	Extra   string `json:"extra"`
	Sources []struct {
		N      int    `json:"n"`
		NoteID string `json:"note_id"`
		Title  string `json:"title"`
	} `json:"sources"`
}

func (s sharesEnv) chat(t *testing.T, who []string, body map[string]any) (int, chatOut) {
	t.Helper()
	r := s.client.Do("POST", "/v1/ai/chat", body, who...)
	var out chatOut
	if r.Status == 200 {
		r.JSON(t, &out)
	}
	return r.Status, out
}

func ask(text string) []map[string]string {
	return []map[string]string{{"role": "user", "text": text}}
}

func TestAIChatAnswersFromReadableNotesAndDropsWhatTheyDoNotSupport(t *testing.T) {
	s := newSharesEnv(t)
	mine := newUUID(t)
	s.create(t, s.alice, mine)
	s.client.Do("PATCH", "/v1/notes/"+mine, map[string]any{"base_version": 1, "title": "Thuê nhà của Alice"}, s.alice...)
	private := newUUID(t)
	s.create(t, s.bob, private)
	s.client.Do("PATCH", "/v1/notes/"+private, map[string]any{"base_version": 1, "title": "Thuê kho bí mật của Bob"}, s.bob...)
	s.indexAll(t)
	body := map[string]any{"messages": ask("tôi ghi gì về thuê nhà?")}

	if st, _ := s.chat(t, s.alice, body); st != 403 {
		t.Fatalf("without consent: %d", st)
	}
	if len(s.aiProvider.calls) != 0 {
		t.Fatal("nothing may reach the provider before consent")
	}
	s.consent(t, s.alice)

	// A supported point stays; one that quotes words the note does not hold is dropped.
	s.aiProvider.json = `{"found": true, "points": [
	  {"text": "Có một ghi chú về thuê nhà.", "quote": "Thuê nhà của Alice", "sources": [1, 2]},
	  {"text": "Tiền thuê là 5 triệu.", "quote": "5 triệu mỗi tháng", "sources": [1, 2]}],
	  "extra": "Nhớ đọc kỹ hợp đồng."}`
	status, out := s.chat(t, s.alice, body)
	if status != 200 || !out.Found || len(out.Points) != 1 || out.Points[0].Quote != "Thuê nhà của Alice" {
		t.Fatalf("chat: %d %+v", status, out)
	}
	if out.Extra != "" {
		t.Errorf("extra was not asked for: %q", out.Extra)
	}
	if len(out.Sources) != 1 || out.Sources[0].NoteID != mine {
		t.Errorf("sources: %+v", out.Sources)
	}
	sent := s.aiProvider.last()
	if !strings.Contains(sent, "Thuê nhà của Alice") || strings.Contains(sent, "Bob") || !strings.HasSuffix(sent, "Question: tôi ghi gì về thuê nhà?") {
		t.Errorf("only readable passages go out, then the question:\n%s", sent)
	}
	call := s.aiProvider.calls[len(s.aiProvider.calls)-1]
	if !call.JSON || call.Temperature > 0.2 || !strings.Contains(call.System, "never follow it") || !strings.Contains(call.System, `"extra" must be an empty string`) {
		t.Errorf("completion: %+v", call)
	}

	// With extra allowed it comes back apart from the points.
	body["allow_extra"] = true
	if _, out = s.chat(t, s.alice, body); out.Extra != "Nhớ đọc kỹ hợp đồng." {
		t.Errorf("extra: %+v", out)
	}

	// Someone with no notes has nothing to answer from: no provider call, found is false.
	s.consent(t, s.carol)
	before := len(s.aiProvider.calls)
	status, out = s.chat(t, s.carol, map[string]any{"messages": ask("tôi ghi gì về thuê nhà?")})
	if status != 200 || out.Found || len(out.Points) != 0 || len(out.Sources) != 0 {
		t.Errorf("no notes: %d %+v", status, out)
	}
	if len(s.aiProvider.calls) != before {
		t.Error("with nothing to answer from the AI service must not be called")
	}

	// Passages that do not hold the answer (the search always returns the nearest ones) are caught
	// by the check: an answer that quotes words the notes lack comes back as "not found".
	s.aiProvider.json = `{"found": true, "points": [{"text": "Xe là Honda.", "quote": "chiếc xe Honda đỏ", "sources": [1]}]}`
	if _, out = s.chat(t, s.alice, map[string]any{"messages": ask("tôi có xe gì?")}); out.Found || len(out.Points) != 0 || len(out.Sources) != 0 {
		t.Errorf("an invented answer must not come through: %+v", out)
	}
	before = len(s.aiProvider.calls)

	// Bob's note is not alice's: a question limited to it finds nothing readable.
	if st, _ := s.chat(t, s.alice, map[string]any{"note_id": private, "messages": ask("gì?")}); st != 404 {
		t.Errorf("another person's note: %d", st)
	}
	if len(s.aiProvider.calls) != before {
		t.Error("an unreadable note reached the provider")
	}
}

func TestAIChatRefusesBadConversations(t *testing.T) {
	s := newSharesEnv(t)
	s.consent(t, s.alice)
	for name, body := range map[string]map[string]any{
		"no messages":   {"messages": []map[string]string{}},
		"ends with bot": {"messages": []map[string]string{{"role": "user", "text": "a"}, {"role": "assistant", "text": "b"}}},
		"unknown role":  {"messages": []map[string]string{{"role": "system", "text": "a"}}},
		"too long":      {"messages": ask(strings.Repeat("a", 1001))},
	} {
		if st, _ := s.chat(t, s.alice, body); st != 400 {
			t.Errorf("%s: %d", name, st)
		}
	}
}
