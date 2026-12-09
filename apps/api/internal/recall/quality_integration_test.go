//go:build integration

package recall_test

import (
	"context"
	"io"
	"log/slog"
	"os"
	"testing"
	"time"

	"note/api/internal/permission"
	"note/api/internal/recall"
)

// TestTheRealModelFindsNotesFromAQuestionInOtherWords checks the search with the real embedding
// model. It runs only when RECALL_EMBED_URL points at the embed service (docker compose up -d embed,
// then RECALL_EMBED_URL=http://127.0.0.1:8090); otherwise it is skipped.
func TestTheRealModelFindsNotesFromAQuestionInOtherWords(t *testing.T) {
	url := os.Getenv("RECALL_EMBED_URL")
	if url == "" {
		t.Skip("RECALL_EMBED_URL is not set")
	}
	e := setup(t)
	real := recall.NewHTTPEmbedder(url, "intfloat/multilingual-e5-small")
	e.indexer = recall.NewIndexer(e.pool, e.body, real, slog.New(slog.NewTextHandler(io.Discard, nil)), -time.Hour)
	e.searcher = recall.NewSearcher(e.pool, real)

	corpus := map[string]string{
		"Thuê nhà":         "## Tiền\n\nChủ nhà báo tăng tiền thuê từ 4 lên 5 triệu một tháng từ đầu năm sau. Hạn trả ngày 5.\n",
		"Xe máy":           "Sáng nay Honda Vision chết máy giữa đường, phải dắt ra tiệm sửa. Thay bugi và lọc gió hết 350k.\n",
		"Nha sĩ":           "Hẹn khám răng thứ sáu 3 giờ chiều ở phòng khám Nụ Cười, nhớ mang phim chụp cũ.\n",
		"Sinh nhật mẹ":     "Ý tưởng quà sinh nhật mẹ: khăn lụa, hoặc đưa mẹ đi ăn buffet hải sản cuối tuần.\n",
		"Học tiếng Anh":    "Mỗi tối học 20 phút từ vựng IELTS bằng app, ôn lại 30 từ sai tuần trước.\n",
		"Họp dự án":        "## Quyết định\n\nChốt ra mắt bản beta vào cuối tháng 1. Lan lo phần thiết kế, Minh lo backend.\n",
		"Công thức phở":    "Nước dùng: xương bò hầm 6 tiếng, gừng nướng, hành tây nướng, quế, hồi, thảo quả.\n",
		"Chuyến đi Đà Lạt": "Đặt homestay gần chợ đêm, thuê xe máy 150k một ngày, đi đồi chè Cầu Đất lúc sáng sớm.\n",
		"Ngân sách":        "Tiết kiệm mỗi tháng 3 triệu vào quỹ dự phòng. Chi tiêu ăn uống không quá 4 triệu.\n",
		"Sách muốn đọc":    "Atomic Habits, Deep Work, và Nhà giả kim.\n",
	}
	for title, md := range corpus {
		e.note(t, e.alice, title, md)
	}
	if got := e.index(t); got != len(corpus) {
		t.Fatalf("indexed %d of %d", got, len(corpus))
	}
	scope, _ := permission.ScopeFor(e.alice)
	cases := []struct{ q, want string }{
		{"giá phòng tăng bao nhiêu", "Thuê nhà"},
		{"rent increase", "Thuê nhà"},
		{"xe bị hỏng", "Xe máy"},
		{"lịch hẹn với nha sĩ khi nào", "Nha sĩ"},
		{"nên tặng gì cho mẹ", "Sinh nhật mẹ"},
		{"mình dự định học từ vựng thế nào", "Học tiếng Anh"},
		{"ai phụ trách thiết kế", "Họp dự án"},
		{"nấu nước lèo cần gì", "Công thức phở"},
		{"đi du lịch Đà Lạt ở đâu", "Chuyến đi Đà Lạt"},
		{"tôi tiết kiệm bao nhiêu mỗi tháng", "Ngân sách"},
		{"cuốn sách nào nên đọc", "Sách muốn đọc"},
	}
	if os.Getenv("RECALL_NO_ACCENTS") != "" {
		cases = []struct{ q, want string }{
			{"gia phong tang bao nhieu", "Thuê nhà"},
			{"xe bi hong", "Xe máy"},
			{"lich hen voi nha si khi nao", "Nha sĩ"},
			{"nen tang gi cho me", "Sinh nhật mẹ"},
			{"minh du dinh hoc tu vung the nao", "Học tiếng Anh"},
			{"ai phu trach thiet ke", "Họp dự án"},
			{"nau nuoc leo can gi", "Công thức phở"},
			{"di du lich Da Lat o dau", "Chuyến đi Đà Lạt"},
			{"toi tiet kiem bao nhieu moi thang", "Ngân sách"},
			{"cuon sach nao nen doc", "Sách muốn đọc"},
		}
	}
	miss := 0
	for _, c := range cases {
		res, err := e.searcher.Search(context.Background(), scope, recall.Query{Text: c.q, Limit: 3})
		if err != nil {
			t.Fatal(err)
		}
		pos := -1
		for i, h := range res.Hits {
			if h.Title == c.want {
				pos = i
			}
		}
		top := ""
		if len(res.Hits) > 0 {
			top = res.Hits[0].Title
		}
		t.Logf("%-40q want %-18s top %-18s (position %d)", c.q, c.want, top, pos+1)
		if pos != 0 {
			miss++
		}
	}
	if miss > 1 && os.Getenv("RECALL_NO_ACCENTS") == "" {
		t.Fatalf("%d of %d questions did not put the right note first", miss, len(cases))
	}
}
