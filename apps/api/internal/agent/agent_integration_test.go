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
	"note/api/internal/folders"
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
	svc := New(notes.New(pool, authz), folders.New(pool, authz), body,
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
	if list, _, _ := svc.ListNotes(ctx, bob, 10, "", mcp.NoteFilter{}); len(list) != 0 {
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
	if err := svc.UpdateNote(ctx, alice, n.ID, mcp.NotePatch{Title: &title}); err != nil {
		t.Fatal(err)
	}
	if list, _, _ := svc.ListNotes(ctx, alice, 10, "", mcp.NoteFilter{}); len(list) != 1 || list[0].Title != title {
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

func TestAnAgentOrganizesNotesInFoldersAndSubPages(t *testing.T) {
	ctx := context.Background()
	svc, alice, bob := setup(t)

	top, err := svc.CreateFolder(ctx, alice, "Từ điển AWS", nil)
	if err != nil {
		t.Fatal(err)
	}
	inner, err := svc.CreateFolder(ctx, alice, "Compute", &top.ID)
	if err != nil || inner.ParentID == nil || *inner.ParentID != top.ID {
		t.Fatalf("nested folder: %+v %v", inner, err)
	}
	list, err := svc.ListFolders(ctx, alice)
	if err != nil || len(list) != 2 {
		t.Fatalf("list folders: %+v %v", list, err)
	}
	if others, _ := svc.ListFolders(ctx, bob); len(others) != 0 {
		t.Errorf("bob sees alice's folders: %+v", others)
	}

	index, err := svc.CreateNote(ctx, alice, mcp.NewNote{Title: "Mục lục", Markdown: "x", FolderID: &top.ID})
	if err != nil || index.FolderID == nil || *index.FolderID != top.ID {
		t.Fatalf("note in folder: %+v %v", index, err)
	}
	// a sub-page without a folder goes where its parent is
	child, err := svc.CreateNote(ctx, alice, mcp.NewNote{Title: "EC2", Markdown: "y", ParentID: &index.ID})
	if err != nil || child.FolderID == nil || *child.FolderID != top.ID {
		t.Fatalf("sub-page: %+v %v", child, err)
	}
	got, err := svc.ReadNote(ctx, alice, child.ID)
	if err != nil || got.ParentID == nil || *got.ParentID != index.ID {
		t.Fatalf("read sub-page: %+v %v", got.ParentID, err)
	}

	// a loop is refused; moving and un-nesting work
	if err := svc.NestNote(ctx, alice, index.ID, &child.ID); err == nil {
		t.Error("a note went under its own sub-page")
	}
	if err := svc.NestNote(ctx, alice, index.ID, &index.ID); err == nil {
		t.Error("a note went under itself")
	}
	if err := svc.MoveNote(ctx, alice, child.ID, &inner.ID); err != nil {
		t.Fatal(err)
	}
	if err := svc.NestNote(ctx, alice, child.ID, nil); err != nil {
		t.Fatal(err)
	}
	got, _ = svc.ReadNote(ctx, alice, child.ID)
	if got.ParentID != nil || got.FolderID == nil || *got.FolderID != inner.ID {
		t.Fatalf("after move: parent %v folder %v", got.ParentID, got.FolderID)
	}
	if err := svc.MoveNote(ctx, alice, child.ID, nil); err != nil {
		t.Fatal(err)
	}
	if got, _ = svc.ReadNote(ctx, alice, child.ID); got.FolderID != nil {
		t.Errorf("out of its folder: %v", got.FolderID)
	}

	// another person's notes and folders cannot be used
	if err := svc.MoveNote(ctx, bob, child.ID, nil); err != mcp.ErrNotFound {
		t.Errorf("bob moved alice's note: %v", err)
	}
	if _, err := svc.CreateNote(ctx, bob, mcp.NewNote{Title: "x", Markdown: "y", FolderID: &top.ID}); err == nil {
		t.Error("bob wrote into alice's folder")
	}
	if _, err := svc.CreateNote(ctx, bob, mcp.NewNote{Title: "x", Markdown: "y", ParentID: &index.ID}); err != mcp.ErrNotFound {
		t.Errorf("bob nested under alice's note: %v", err)
	}
}

func TestAnAgentFindsPinsStylesAndManagesSteps(t *testing.T) {
	ctx := context.Background()
	svc, alice, _ := setup(t)

	f, err := svc.CreateFolder(ctx, alice, "AWS", nil)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := svc.CreateNote(ctx, alice, mcp.NewNote{Title: "S3", Markdown: "x", Tags: []string{"aws-saa"}})
	b, _ := svc.CreateNote(ctx, alice, mcp.NewNote{Title: "EC2", Markdown: "y", Tags: []string{"AWS-SAA", "compute"}, FolderID: &f.ID})
	if _, err := svc.CreateNote(ctx, alice, mcp.NewNote{Title: "Khác", Markdown: "z"}); err != nil {
		t.Fatal(err)
	}

	// filters: by tag (case and # ignored by the tool), by folder, notes in no folder, paging
	byTag, next, err := svc.ListNotes(ctx, alice, 1, "", mcp.NoteFilter{Tag: "aws-saa"})
	if err != nil || len(byTag) != 1 || next == "" {
		t.Fatalf("tag page 1: %v %q %v", byTag, next, err)
	}
	more, next2, err := svc.ListNotes(ctx, alice, 1, next, mcp.NoteFilter{Tag: "aws-saa"})
	if err != nil || len(more) != 1 || next2 != "" || more[0].ID == byTag[0].ID {
		t.Fatalf("tag page 2: %v %q %v", more, next2, err)
	}
	inFolder, _, _ := svc.ListNotes(ctx, alice, 50, "", mcp.NoteFilter{FolderID: &f.ID})
	if len(inFolder) != 1 || inFolder[0].ID != b.ID {
		t.Errorf("in folder: %v", inFolder)
	}
	loose, _, _ := svc.ListNotes(ctx, alice, 50, "", mcp.NoteFilter{NoFolder: true})
	if len(loose) != 2 {
		t.Errorf("in no folder: %v", loose)
	}

	// pin and style show up in reads and lists
	pin := true
	if err := svc.UpdateNote(ctx, alice, a.ID, mcp.NotePatch{Pinned: &pin}); err != nil {
		t.Fatal(err)
	}
	if err := svc.SetStyle(ctx, alice, a.ID, "📘", "blue"); err != nil {
		t.Fatal(err)
	}
	if err := svc.SetStyle(ctx, alice, f.ID, "☁️", ""); err != nil {
		t.Fatal(err)
	}
	got, _ := svc.ReadNote(ctx, alice, a.ID)
	if !got.Pinned || got.Icon != "📘" || got.Color != "blue" {
		t.Errorf("read: pinned %v icon %q color %q", got.Pinned, got.Icon, got.Color)
	}
	if fl, _ := svc.ListFolders(ctx, alice); len(fl) != 1 || fl[0].Icon != "☁️" {
		t.Errorf("folder style: %+v", fl)
	}
	if err := svc.SetStyle(ctx, alice, a.ID, "", "purple-ish"); err == nil {
		t.Error("a color outside the set was stored")
	}
	unpin := false
	_ = svc.UpdateNote(ctx, alice, a.ID, mcp.NotePatch{Pinned: &unpin})
	_ = svc.SetStyle(ctx, alice, a.ID, "", "")
	if got, _ = svc.ReadNote(ctx, alice, a.ID); got.Pinned || got.Icon != "" {
		t.Errorf("unpin and unstyle: %+v", got.NoteInfo)
	}

	// a folder can be renamed and moved; a sub-page shows in its parent's read
	g, _ := svc.CreateFolder(ctx, alice, "Học", nil)
	name := "AWS SAA"
	if moved, err := svc.UpdateFolder(ctx, alice, f.ID, mcp.FolderPatch{Name: &name, ParentID: &g.ID}); err != nil || moved.Name != name || moved.ParentID == nil {
		t.Fatalf("update folder: %+v %v", moved, err)
	}
	if _, err := svc.UpdateFolder(ctx, alice, g.ID, mcp.FolderPatch{ParentID: &f.ID}); err == nil {
		t.Error("a folder went inside its own subfolder")
	}
	if err := svc.NestNote(ctx, alice, b.ID, &a.ID); err != nil {
		t.Fatal(err)
	}
	if got, _ = svc.ReadNote(ctx, alice, a.ID); len(got.SubPages) != 1 || got.SubPages[0].ID != b.ID {
		t.Errorf("sub-pages: %+v", got.SubPages)
	}

	// steps: made under a task, listed inside it, ticked, and deleted with it
	day := "2026-12-29"
	title := "Ôn tập tuần 2"
	task, err := svc.CreateTask(ctx, alice, mcp.TaskInput{Title: &title, Day: &day})
	if err != nil {
		t.Fatal(err)
	}
	var stepIDs []string
	for _, s := range []string{"Đọc S3", "Làm quiz"} {
		s := s
		st, err := svc.CreateTask(ctx, alice, mcp.TaskInput{Title: &s, Day: &day, ParentID: &task.ID})
		if err != nil || st.Day != nil {
			t.Fatalf("step: %+v %v", st, err)
		}
		stepIDs = append(stepIDs, st.ID)
	}
	if _, err := svc.CreateTask(ctx, alice, mcp.TaskInput{Title: &title, ParentID: &stepIDs[0]}); err == nil {
		t.Error("a step got a step")
	}
	if _, err := svc.CompleteTask(ctx, alice, stepIDs[0], true, day); err != nil {
		t.Fatal(err)
	}
	list, _ := svc.ListTasks(ctx, alice, "all", day, 50)
	if len(list) != 1 || len(list[0].Steps) != 2 || list[0].Steps[0].Title != "Đọc S3" || !list[0].Steps[0].Done || list[0].Steps[1].Done {
		t.Fatalf("steps in the list: %+v", list)
	}
	if err := svc.DeleteTask(ctx, alice, stepIDs[1]); err != nil {
		t.Fatal(err)
	}
	if list, _ = svc.ListTasks(ctx, alice, "all", day, 50); len(list[0].Steps) != 1 {
		t.Errorf("after deleting a step: %+v", list[0].Steps)
	}
	if err := svc.DeleteTask(ctx, alice, task.ID); err != nil {
		t.Fatal(err)
	}
	if list, _ = svc.ListTasks(ctx, alice, "all", day, 50); len(list) != 0 {
		t.Errorf("after deleting the task: %+v", list)
	}
	if _, err := svc.CompleteTask(ctx, alice, stepIDs[0], false, day); err != mcp.ErrNotFound {
		t.Errorf("a step outlived its task: %v", err)
	}

	// search by meaning says when it is off
	if _, _, err := svc.SearchByMeaning(ctx, alice, "lưu trữ", 5); err != mcp.ErrUnavailable {
		t.Errorf("meaning search without an index: %v", err)
	}
}
