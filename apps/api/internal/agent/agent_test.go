package agent

import (
	"errors"
	"testing"

	"note/api/internal/mcp"
	"note/api/internal/notes"
	"note/api/internal/permission"
	"note/api/internal/useritems"
)

func s(v string) *string { return &v }
func n(v int) *int       { return &v }

func TestWhichTasksEachFilterShows(t *testing.T) {
	const today = "2026-11-25" // a Wednesday
	cases := []struct {
		name   string
		task   taskJSON
		filter string
		want   bool
	}{
		{"open one-off", taskJSON{Title: "a", Day: s(today), Repeat: "none"}, "open", true},
		{"done one-off", taskJSON{Title: "a", Day: s(today), Repeat: "none", DoneDay: s("2026-11-20")}, "open", false},
		{"done one-off shows under done", taskJSON{Title: "a", Day: s(today), Repeat: "none", DoneDay: s("2026-11-20")}, "done", true},
		{"daily done yesterday is open today", taskJSON{Title: "a", Day: s("2026-11-01"), Repeat: "daily", DoneDay: s("2026-11-24")}, "open", true},
		{"daily done today", taskJSON{Title: "a", Day: s("2026-11-01"), Repeat: "daily", DoneDay: s(today)}, "open", false},
		{"late one-off is in today", taskJSON{Title: "a", Day: s("2026-11-20"), Repeat: "none"}, "today", true},
		{"tomorrow is not today", taskJSON{Title: "a", Day: s("2026-11-26"), Repeat: "none"}, "today", false},
		{"tomorrow is upcoming", taskJSON{Title: "a", Day: s("2026-11-26"), Repeat: "none"}, "upcoming", true},
		{"weekday task on a Wednesday", taskJSON{Title: "a", Day: s("2026-11-02"), Repeat: "weekdays"}, "today", true},
		{"weekday task on a Saturday", taskJSON{Title: "a", Day: s("2026-11-02"), Repeat: "weekdays"}, "all", true},
		{"weekly on another weekday", taskJSON{Title: "a", Day: s("2026-11-02"), Repeat: "weekly"}, "today", false}, // Monday
		{"monthly on the 25th", taskJSON{Title: "a", Day: s("2026-01-25"), Repeat: "monthly"}, "today", true},
		{"monthly on another date", taskJSON{Title: "a", Day: s("2026-01-24"), Repeat: "monthly"}, "today", false},
		{"no day is not today", taskJSON{Title: "a", Repeat: "none"}, "today", false},
		{"repeat not yet started", taskJSON{Title: "a", Day: s("2026-12-01"), Repeat: "daily"}, "today", false},
	}
	for _, c := range cases {
		if got := match(c.task, c.filter, today); got != c.want {
			t.Errorf("%s: match(%s) = %v, want %v", c.name, c.filter, got, c.want)
		}
	}
	if onDay(taskJSON{Day: s("not a day"), Repeat: "daily"}, today) {
		t.Error("a bad day matched")
	}
}

func TestChangingATaskKeepsWhatTheAgentDidNotTouch(t *testing.T) {
	link := s("n1")
	task := taskJSON{Title: "Họp", Day: s("2026-11-26"), Start: n(540), End: n(600), Remind: n(15), Repeat: "weekly",
		List: "Work", Priority: true, NoteID: link, ItemKey: s("1:2"), Order: n(3), CreatedAt: 7}
	apply(&task, mcp.TaskInput{Title: s("  Họp nhóm  "), Priority: new(bool)})
	if task.Title != "Họp nhóm" || task.Priority || task.Start == nil || *task.Start != 540 || task.ItemKey == nil || *task.Order != 3 || task.CreatedAt != 7 {
		t.Fatalf("%+v", task)
	}
	apply(&task, mcp.TaskInput{ClearDay: true})
	if task.Day != nil || task.Start != nil || task.End != nil || task.Remind != nil {
		t.Fatalf("clear_day must remove the time too: %+v", task)
	}
	apply(&task, mcp.TaskInput{NoteID: s("")})
	if task.NoteID != nil || task.ItemKey != nil {
		t.Fatalf("an empty note_id unlinks the checklist item as well: %+v", task)
	}
}

func TestSortTasks(t *testing.T) {
	ts := []mcp.Task{{Title: "none"}, {Title: "late", Day: s("2026-11-26"), Start: n(600)}, {Title: "early", Day: s("2026-11-26"), Start: n(60)},
		{Title: "anytime", Day: s("2026-11-26")}, {Title: "first", Day: s("2026-11-25")}}
	sortTasks(ts)
	var got []string
	for _, x := range ts {
		got = append(got, x.Title)
	}
	want := []string{"first", "early", "late", "anytime", "none"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("order %v, want %v", got, want)
		}
	}
}

func TestSearchHelpers(t *testing.T) {
	if fold("Sữa Tươi Đà Nẵng") != "sua tuoi da nang" {
		t.Errorf("fold: %q", fold("Sữa Tươi Đà Nẵng"))
	}
	if !containsAll(fold("Mua Sữa"), []string{"sua", "mua"}) || containsAll("a", []string{"b"}) {
		t.Error("containsAll")
	}
	text := "đầu tiên\nCần mua sữa tươi cho bé\ncuối"
	sn, ok := snippetFor(text, []string{"sua", "tuoi"})
	if !ok || sn != "Cần mua sữa tươi cho bé" {
		t.Errorf("snippet: %q %v", sn, ok)
	}
	// words on different lines still match
	if _, ok := snippetFor("mua\nsữa", []string{"mua", "sua"}); !ok {
		t.Error("words over two lines")
	}
	if _, ok := snippetFor(text, []string{"khong co"}); ok {
		t.Error("a missing word matched")
	}
}

func TestErrorsAreMappedWithoutLeakingTheirCause(t *testing.T) {
	for err, want := range map[error]error{
		permission.ErrForbiddenOrMissing: mcp.ErrNotFound,
		notes.ErrIDUnavailable:           mcp.ErrNotFound,
		permission.ErrDeleted:            mcp.ErrNotFound,
	} {
		if got := mapErr(err); !errors.Is(got, want) {
			t.Errorf("%v -> %v", err, got)
		}
	}
	var inv mcp.InvalidError
	if !errors.As(mapErr(useritems.ErrInvalid), &inv) {
		t.Error("an invalid task should say why")
	}
	if got := mapErr(errors.New("pq: secret detail")); got == nil || errors.Is(got, mcp.ErrNotFound) {
		t.Errorf("an unknown error must stay unknown: %v", got)
	}
}

func TestNewUUIDLooksRight(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 100; i++ {
		id := newUUID()
		if len(id) != 36 || id[14] != '4' || seen[id] {
			t.Fatalf("bad or repeated uuid %q", id)
		}
		seen[id] = true
	}
}
