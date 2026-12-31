//go:build integration

package recall_test

import (
	"context"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/agent"
	"note/api/internal/audit"
	"note/api/internal/bodysync"
	"note/api/internal/folders"
	"note/api/internal/lifecycle"
	"note/api/internal/mcp"
	"note/api/internal/notes"
	"note/api/internal/permission"
	"note/api/internal/recall"
	"note/api/internal/recall/recalltest"
	"note/api/internal/testdb"
	"note/api/internal/useritems"
	"note/api/internal/yjs"
)

type env struct {
	pool     *pgxpool.Pool
	body     *bodysync.Service
	agent    *agent.Service
	life     *lifecycle.Service
	emb      *recalltest.Embedder
	indexer  *recall.Indexer
	searcher *recall.Searcher
	alice    string
	bob      string
}

func setup(t *testing.T) *env {
	t.Helper()
	ctx := context.Background()
	pool := testdb.New(t)
	e := &env{pool: pool, emb: &recalltest.Embedder{}}
	for email, id := range map[string]*string{"alice@example.test": &e.alice, "bob@example.test": &e.bob} {
		if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id::text`, email).Scan(id); err != nil {
			t.Fatal(err)
		}
	}
	authz := permission.New()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	body := bodysync.New(pool, authz, yjs.New())
	e.body = body
	e.life = lifecycle.New(pool, authz, body, audit.New(io.Discard), log)
	e.agent = agent.New(notes.New(pool, authz), folders.New(pool, authz), body, e.life, useritems.New(pool), yjs.New())
	// a negative debounce: every note is old enough to be read at once
	e.indexer = recall.NewIndexer(pool, body, e.emb, log, -time.Hour)
	e.searcher = recall.NewSearcher(pool, e.emb)
	return e
}

func (e *env) note(t *testing.T, user, title, md string) string {
	t.Helper()
	n, err := e.agent.CreateNote(context.Background(), user, mcp.NewNote{Title: title, Markdown: md})
	if err != nil {
		t.Fatal(err)
	}
	return n.ID
}

func (e *env) index(t *testing.T) int {
	t.Helper()
	total := 0
	for {
		n, err := e.indexer.IndexPending(context.Background(), 50)
		if err != nil {
			t.Fatal(err)
		}
		if n == 0 {
			return total
		}
		total += n
	}
}

func (e *env) ask(t *testing.T, user, q string) recall.Result {
	t.Helper()
	scope, err := permission.ScopeFor(user)
	if err != nil {
		t.Fatal(err)
	}
	res, err := e.searcher.Search(context.Background(), scope, recall.Query{Text: q})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func titles(r recall.Result) []string {
	out := []string{}
	for _, h := range r.Hits {
		out = append(out, h.Title)
	}
	return out
}

func TestAskingFindsTheNoteAboutIt(t *testing.T) {
	e := setup(t)
	e.note(t, e.alice, "Thuê nhà", "## Tiền\n\nChủ nhà tăng tiền thuê lên 5 triệu, hạn trả ngày 5 hàng tháng.\n")
	e.note(t, e.alice, "Đi chợ", "Mua rau muống, cà chua và trứng.\n")
	e.note(t, e.alice, "Học Go", "Đọc về goroutine và channel.\n")
	if got := e.index(t); got != 3 {
		t.Fatalf("indexed %d notes", got)
	}

	res := e.ask(t, e.alice, "bữa trước tôi ghi gì về tiền thuê nhà")
	if res.Mode != "meaning" || len(res.Hits) == 0 || res.Hits[0].Title != "Thuê nhà" {
		t.Fatalf("got %v mode %s", titles(res), res.Mode)
	}
	if len(res.Hits[0].Passages) == 0 || res.Hits[0].Passages[0].Heading != "Tiền" {
		t.Fatalf("passages: %+v", res.Hits[0].Passages)
	}
	// words without accents find text with accents
	if res := e.ask(t, e.alice, "tien thue nha"); len(res.Hits) == 0 || res.Hits[0].Title != "Thuê nhà" {
		t.Fatalf("no accents: %v", titles(res))
	}
	if res := e.ask(t, e.alice, "goroutine"); len(res.Hits) == 0 || res.Hits[0].Title != "Học Go" {
		t.Fatalf("goroutine: %v", titles(res))
	}
}

func TestNobodySeesAnotherPersonsNotes(t *testing.T) {
	e := setup(t)
	e.note(t, e.alice, "Mật khẩu wifi", "Mật khẩu wifi nhà là hoa-sen-2026.\n")
	e.index(t)
	if res := e.ask(t, e.bob, "mật khẩu wifi"); len(res.Hits) != 0 {
		t.Fatalf("bob saw %v", titles(res))
	}
	if res := e.ask(t, e.alice, "mật khẩu wifi"); len(res.Hits) != 1 {
		t.Fatalf("alice saw %v", titles(res))
	}
}

func TestANoteInTheTrashIsForgottenAndComesBackWhenRestored(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	id := e.note(t, e.alice, "Hợp đồng", "Hợp đồng thuê văn phòng đến hết năm 2027.\n")
	e.index(t)
	if res := e.ask(t, e.alice, "hợp đồng văn phòng"); len(res.Hits) != 1 {
		t.Fatalf("before: %v", titles(res))
	}
	scope, _ := permission.ScopeFor(e.alice)
	if _, err := e.life.Delete(ctx, scope, id, "k-del", nil); err != nil {
		t.Fatal(err)
	}
	var chunks int
	if err := e.pool.QueryRow(ctx, `SELECT count(*) FROM note_chunks WHERE note_id = $1::uuid`, id).Scan(&chunks); err != nil || chunks != 0 {
		t.Fatalf("the trash still holds %d passages (%v)", chunks, err)
	}
	if res := e.ask(t, e.alice, "hợp đồng văn phòng"); len(res.Hits) != 0 {
		t.Fatalf("in the trash: %v", titles(res))
	}
	if _, err := e.life.Restore(ctx, scope, id, "k-res"); err != nil {
		t.Fatal(err)
	}
	e.index(t)
	if res := e.ask(t, e.alice, "hợp đồng văn phòng"); len(res.Hits) != 1 {
		t.Fatalf("after restore: %v", titles(res))
	}
}

func TestAnEditIsIndexedAgainAndAnUnchangedNoteIsNot(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	id := e.note(t, e.alice, "Kế hoạch", "Tuần này làm báo cáo.\n")
	e.index(t)
	calls := e.emb.Calls
	if e.index(t) != 0 || e.emb.Calls != calls {
		t.Fatal("an unchanged note was embedded again")
	}
	if err := e.agent.AppendToNote(ctx, e.alice, id, "Thêm: đặt vé máy bay đi Đà Nẵng.\n"); err != nil {
		t.Fatal(err)
	}
	if e.index(t) != 1 {
		t.Fatal("the edited note was not indexed again")
	}
	if res := e.ask(t, e.alice, "vé máy bay Đà Nẵng"); len(res.Hits) == 0 || res.Hits[0].Title != "Kế hoạch" {
		t.Fatalf("the new text is not found: %v", titles(res))
	}
}

func TestWhenTheEmbeddingServiceIsDownWordsStillWork(t *testing.T) {
	e := setup(t)
	e.note(t, e.alice, "Bác sĩ", "Hẹn khám răng thứ sáu.\n")
	e.index(t)
	e.emb.Down = true
	res := e.ask(t, e.alice, "khám răng")
	if res.Mode != "words" || len(res.Hits) != 1 {
		t.Fatalf("mode %s hits %v", res.Mode, titles(res))
	}
	// a new note waits in the backlog until the service is back
	e.note(t, e.alice, "Mới", "Một ghi chú mới.\n")
	if _, err := e.indexer.IndexPending(context.Background(), 10); err == nil {
		t.Fatal("expected the service error")
	}
	if n, _ := e.indexer.Backlog(context.Background()); n != 1 {
		t.Fatalf("backlog %d", n)
	}
	e.emb.Down = false
	if e.index(t) != 1 {
		t.Fatal("the note was not indexed once the service was back")
	}
}

func TestDatesAndTagsNarrowTheSearch(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	old := e.note(t, e.alice, "Cũ", "Chuyện thuê nhà cũ.\n")
	e.note(t, e.alice, "Mới", "Chuyện thuê nhà mới.\n")
	e.index(t)
	if _, err := e.pool.Exec(ctx, `UPDATE notes SET updated_at = now() - interval '40 days' WHERE id = $1::uuid`, old); err != nil {
		t.Fatal(err)
	}
	scope, _ := permission.ScopeFor(e.alice)
	from := time.Now().Add(-7 * 24 * time.Hour)
	res, err := e.searcher.Search(ctx, scope, recall.Query{Text: "thuê nhà", From: &from})
	if err != nil || len(res.Hits) != 1 || res.Hits[0].Title != "Mới" {
		t.Fatalf("from: %v %v", titles(res), err)
	}
	to := time.Now().Add(-7 * 24 * time.Hour)
	res, err = e.searcher.Search(ctx, scope, recall.Query{Text: "thuê nhà", To: &to})
	if err != nil || len(res.Hits) != 1 || res.Hits[0].Title != "Cũ" {
		t.Fatalf("to: %v %v", titles(res), err)
	}
}

func TestAnEmptyOrHugeQuestionIsRefused(t *testing.T) {
	e := setup(t)
	scope, _ := permission.ScopeFor(e.alice)
	for _, q := range []string{"", "   ", string(make([]rune, recall.MaxQueryChars+1))} {
		if _, err := e.searcher.Search(context.Background(), scope, recall.Query{Text: q}); err == nil {
			t.Fatalf("accepted %.10q", q)
		}
	}
}

func TestRecentGivesTheNotesChangedLastNewestFirst(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	old := e.note(t, e.alice, "Cũ", "Chuyện cũ.\n")
	e.note(t, e.alice, "Mới", "Chuyện mới.\n")
	mid := e.note(t, e.alice, "Giữa", "Chuyện giữa.\n")
	e.note(t, e.bob, "Của Bob", "Không phải của Alice.\n")
	e.index(t)
	for id, ago := range map[string]string{old: "40 days", mid: "1 day"} {
		if _, err := e.pool.Exec(ctx, `UPDATE notes SET updated_at = now() - $2::interval WHERE id = $1::uuid`, id, ago); err != nil {
			t.Fatal(err)
		}
	}
	scope, _ := permission.ScopeFor(e.alice)
	res, err := e.searcher.Search(ctx, scope, recall.Query{Text: "my latest note", Recent: true})
	if err != nil || res.Mode != "recent" {
		t.Fatalf("%v %v", res.Mode, err)
	}
	if got := titles(res); len(got) != 3 || got[0] != "Mới" || got[1] != "Giữa" || got[2] != "Cũ" {
		t.Fatalf("newest first, only Alice's: %v", got)
	}
	from := time.Now().Add(-2 * 24 * time.Hour)
	to := time.Now().Add(-12 * time.Hour)
	res, err = e.searcher.Search(ctx, scope, recall.Query{Text: "yesterday", Recent: true, From: &from, To: &to})
	if err != nil || len(res.Hits) != 1 || res.Hits[0].Title != "Giữa" || len(res.Hits[0].Passages) == 0 {
		t.Fatalf("in a range: %v %v", titles(res), err)
	}
}
