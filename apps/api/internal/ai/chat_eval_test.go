package ai

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

// A check of the chat against the real Gemini API: does a model (or a new version of it) still write
// answers that the verification keeps? It costs a few requests, so it runs only on purpose:
//
//	CALMNOTE_CHAT_EVAL=1 GEMINI_API_KEY=... go test ./internal/ai -run TestChatQualityWithGemini -v
//
// The key comes from the environment, never from the repository. For each question it prints how many
// points the model wrote and how many the verification kept (a high drop rate means the model's quotes
// are not verbatim and answers will often say "not found"), and fails when an answer that the notes
// hold is lost, or an answer the notes do not hold is shown.
var evalNotes = []chatSource{
	{noteID: "n1", title: "Nha sĩ", text: "Checklist (counted by the app): 1 done, 2 not done yet.\n\n- [x] gọi phòng khám\n- [ ] mua kem đánh răng\n- [ ] đặt lịch tái khám\n\nHẹn khám răng thứ sáu 3 giờ chiều ở phòng khám Nụ Cười."},
	{noteID: "n2", title: "Thuê nhà", text: "Tiền · Chủ nhà báo tăng tiền thuê từ 4 lên 5 triệu một tháng từ đầu năm sau.\n\nĐóng tiền vào ngày 5 hàng tháng, chuyển khoản."},
	{noteID: "n3", title: "Weekly sync", text: "Decisions: ship the beta on Friday. Anna owns the release notes. Open question: do we support Android 9?"},
}

var evalCases = []struct {
	name     string
	question string
	// contains: a word the kept points must hold (in the point or its quote); "" = the notes do not answer
	contains string
}{
	{"vi checklist state", "Việc nào ở nha sĩ đã xong?", "phòng khám"},
	{"vi count", "Còn mấy việc chưa xong trong ghi chú nha sĩ?", "2"},
	{"vi detail", "Hẹn khám răng lúc mấy giờ?", "3 giờ"},
	{"vi rent", "Tiền thuê nhà tăng lên bao nhiêu?", "5 triệu"},
	{"en decision", "What did we decide about the beta?", "Friday"},
	{"en owner", "Who owns the release notes?", "Anna"},
	{"unanswerable", "Bác sĩ nha khoa tên là gì?", ""},
	{"unrelated", "What is the capital of France?", ""},
}

func TestChatQualityWithGemini(t *testing.T) {
	if os.Getenv("CALMNOTE_CHAT_EVAL") != "1" {
		t.Skip("set CALMNOTE_CHAT_EVAL=1 and GEMINI_API_KEY to run this against the real API")
	}
	g, err := newGemini(os.Getenv)
	if err != nil {
		t.Fatal(err)
	}
	var wrote, kept int
	for _, c := range evalCases {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		res, err := g.Complete(ctx, Completion{
			System:      chatSystem + "\n" + extraOff,
			Messages:    chatMessages([]Message{{Role: "user", Text: c.question}}, evalNotes, ""),
			MaxTokens:   maxChatAnswer,
			Temperature: chatTemperature,
			JSON:        true,
		})
		cancel()
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		var raw struct {
			Points []json.RawMessage `json:"points"`
		}
		_ = json.Unmarshal([]byte(strings.TrimSpace(strings.Trim(res.Text, "`"))), &raw)
		got, err := verify(res.Text, evalNotes, false)
		if err != nil {
			t.Errorf("%s: the reply could not be read: %v\n%s", c.name, err, res.Text)
			continue
		}
		wrote += len(raw.Points)
		kept += len(got.Points)
		t.Logf("%-20s wrote %d, kept %d, found=%v", c.name, len(raw.Points), len(got.Points), got.Found)
		if c.contains == "" {
			if got.Found {
				t.Errorf("%s: the notes do not answer this, but the chat showed: %+v", c.name, got.Points)
			}
			continue
		}
		if !got.Found {
			t.Errorf("%s: the notes hold the answer but it was lost (model wrote %d points)\n%s", c.name, len(raw.Points), res.Text)
			continue
		}
		hit := false
		for _, p := range got.Points {
			if strings.Contains(strings.ToLower(p.Text+" "+p.Quote), strings.ToLower(c.contains)) {
				hit = true
			}
		}
		if !hit {
			t.Errorf("%s: no kept point mentions %q: %+v", c.name, c.contains, got.Points)
		}
	}
	if wrote > 0 {
		t.Logf("overall: the model wrote %d points, %d kept (%.0f%% dropped)", wrote, kept, 100*float64(wrote-kept)/float64(wrote))
	}
}
