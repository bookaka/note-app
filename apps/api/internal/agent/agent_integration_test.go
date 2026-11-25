//go:build integration

package agent

import (
	"context"
	"io"
	"log/slog"
	"strings"
	"testing"

	"note/api/internal/audit"
	"note/api/internal/bodysync"
	"note/api/internal/lifecycle"
	"note/api/internal/mcp"
	"note/api/internal/notes"
	"note/api/internal/permission"
	"note/api/internal/testdb"
	"note/api/internal/useritems"
	"note/api/internal/yjs"
)

func setup(t *testing.T) (*Service, string, string) {
	t.Helper()
	ctx := context.Background()
	pool := testdb.New(t)
	var alice, bob string
	for email, id := range map[string]*string{"alice@example.test": &alice, "bob@example.test": &bob} {
		if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id::text`, email).Scan(id); err != nil {
			t.Fatal(err)
		}
	}
	authz := permission.New()
	body := bodysync.New(pool, authz, yjs.New())
	svc := New(notes.New(pool, authz), body,
		lifecycle.New(pool, authz, body, audit.New(io.Discard), slog.New(slog.NewTextHandler(io.Discard, nil))),
		useritems.New(pool), yjs.New())
	return svc, alice, bob
}

func TestAnAgentWorksOnItsPersonsNotes(t *testing.T) {
	ctx := context.Background()
	svc, alice, bob := setup(t)

	n, err := svc.CreateNote(ctx, alice, mcp.NewNote{Title: "Nghiên cứu sữa", Tags: []string{"research"},
		Markdown: "# Tóm tắt\n\nSữa tươi có **nhiều** canxi.\n\n## Việc\n\n- [ ] mua sữa\n"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := svc.ReadNote(ctx, alice, n.ID)
	if err != nil || got.Title != "Nghiên cứu sữa" || !strings.Contains(got.Markdown, "**nhiều**") || !strings.Contains(got.Markdown, "- [ ] mua sữa") {
		t.Fatalf("read: %+v %v", got, err)
	}
	if len(got.Headings) != 2 {
		t.Fatalf("headings: %v", got.Headings)
	}

	if err := svc.AppendToNote(ctx, alice, n.ID, "## Nguồn\n\n- [Viện dinh dưỡng](https://example.test)\n"); err != nil {
		t.Fatal(err)
	}
	if err := svc.ReplaceSection(ctx, alice, n.ID, "việc", "- [x] đã mua\n- [ ] mua trứng"); err != nil {
		t.Fatal(err)
	}
	got, _ = svc.ReadNote(ctx, alice, n.ID)
	for _, want := range []string{"## Nguồn", "(https://example.test)", "- [x] đã mua", "- [ ] mua trứng", "canxi"} {
		if !strings.Contains(got.Markdown, want) {
			t.Errorf("missing %q:\n%s", want, got.Markdown)
		}
	}
	if strings.Contains(got.Markdown, "- [ ] mua sữa") {
		t.Errorf("the replaced section kept its old text:\n%s", got.Markdown)
	}
	if got.Version <= 1 {
		t.Errorf("the edits were not recorded as versions: %d", got.Version)
	}

	// search finds it by title and by text, without accents
	for _, q := range []string{"nghien cuu", "canxi", "trung"} {
		found, err := svc.SearchNotes(ctx, alice, q, 5)
		if err != nil || len(found) != 1 || found[0].ID != n.ID {
			t.Errorf("search %q: %+v %v", q, found, err)
		}
	}
	if found, _ := svc.SearchNotes(ctx, alice, "khong co gi", 5); len(found) != 0 {
		t.Errorf("a miss matched: %+v", found)
	}

	// another person sees nothing of it, and every door answers "not found"
	if found, _ := svc.SearchNotes(ctx, bob, "canxi", 5); len(found) != 0 {
		t.Errorf("bob found alice's note: %+v", found)
	}
	if list, _, _ := svc.ListNotes(ctx, bob, 10, ""); len(list) != 0 {
		t.Errorf("bob lists alice's notes: %+v", list)
	}
	if _, err := svc.ReadNote(ctx, bob, n.ID); err != mcp.ErrNotFound {
		t.Errorf("bob reads: %v", err)
	}
	if err := svc.AppendToNote(ctx, bob, n.ID, "x"); err != mcp.ErrNotFound {
		t.Errorf("bob appends: %v", err)
	}
	if err := svc.TrashNote(ctx, bob, n.ID); err != mcp.ErrNotFound {
		t.Errorf("bob trashes: %v", err)
	}
	if err := svc.ReplaceSection(ctx, alice, n.ID, "không có mục này", "x"); err != mcp.ErrSectionNotFound {
		t.Errorf("a missing section: %v", err)
	}

	// rename, then trash: the note leaves the lists but is not deleted for good
	title := "Đã đổi tên"
	if err := svc.UpdateNote(ctx, alice, n.ID, &title, nil); err != nil {
		t.Fatal(err)
	}
	if list, _, _ := svc.ListNotes(ctx, alice, 10, ""); len(list) != 1 || list[0].Title != title {
		t.Fatalf("list: %+v", list)
	}
	if err := svc.TrashNote(ctx, alice, n.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ReadNote(ctx, alice, n.ID); err != mcp.ErrNotFound {
		t.Errorf("a trashed note can still be read: %v", err)
	}
}

func TestAnAgentWorksOnTasks(t *testing.T) {
	ctx := context.Background()
	svc, alice, bob := setup(t)
	day, start, remind := "2026-11-26", 540, 15
	task, err := svc.CreateTask(ctx, alice, mcp.TaskInput{Title: s("Họp nhóm"), Day: &day, Start: &start, Remind: &remind})
	if err != nil || task.Repeat != "none" {
		t.Fatalf("create: %+v %v", task, err)
	}
	// a reminder without a start is refused by the server's own rule
	if _, err := svc.CreateTask(ctx, alice, mcp.TaskInput{Title: s("x"), Remind: &remind}); err == nil {
		t.Fatal("a reminder without a start was accepted")
	} else if _, ok := err.(mcp.InvalidError); !ok {
		t.Fatalf("not an invalid-task error: %v", err)
	}
	list, err := svc.ListTasks(ctx, alice, "open", "2026-11-25", 10)
	if err != nil || len(list) != 1 || list[0].Title != "Họp nhóm" {
		t.Fatalf("list: %+v %v", list, err)
	}
	if up, _ := svc.ListTasks(ctx, alice, "upcoming", "2026-11-25", 10); len(up) != 1 {
		t.Errorf("upcoming: %+v", up)
	}
	if today, _ := svc.ListTasks(ctx, alice, "today", "2026-11-25", 10); len(today) != 0 {
		t.Errorf("today: %+v", today)
	}
	done, err := svc.CompleteTask(ctx, alice, task.ID, true, "2026-11-26")
	if err != nil || done.DoneDay == nil {
		t.Fatalf("complete: %+v %v", done, err)
	}
	if open, _ := svc.ListTasks(ctx, alice, "open", "2026-11-26", 10); len(open) != 0 {
		t.Errorf("a done task is still open: %+v", open)
	}
	up, err := svc.UpdateTask(ctx, alice, task.ID, mcp.TaskInput{ClearDay: true})
	if err != nil || up.Day != nil || up.Start != nil || up.Title != "Họp nhóm" {
		t.Fatalf("clear day: %+v %v", up, err)
	}
	if _, err := svc.UpdateTask(ctx, bob, task.ID, mcp.TaskInput{Title: s("hijack")}); err != mcp.ErrNotFound {
		t.Errorf("bob changed alice's task: %v", err)
	}
	if got, _ := svc.ListTasks(ctx, bob, "all", "2026-11-26", 10); len(got) != 0 {
		t.Errorf("bob lists alice's tasks: %+v", got)
	}
}
