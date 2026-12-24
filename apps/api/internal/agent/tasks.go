package agent

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"time"

	"note/api/internal/mcp"
	"note/api/internal/permission"
	"note/api/internal/useritems"
)

// taskJSON is a task as the app syncs it (internal/useritems taskData). Fields the agent does not
// touch (a checklist link, steps, order) are kept as they were when it changes a task.
type taskJSON struct {
	Title     string  `json:"title"`
	Day       *string `json:"day"`
	Start     *int    `json:"start"`
	End       *int    `json:"end"`
	Remind    *int    `json:"remind"`
	Repeat    string  `json:"repeat"`
	List      string  `json:"list"`
	Priority  bool    `json:"priority"`
	DoneDay   *string `json:"done_day"`
	NoteID    *string `json:"note_id"`
	ItemKey   *string `json:"item_key"`
	Parent    *string `json:"parent"`
	Order     *int    `json:"order"`
	CreatedAt int64   `json:"created_at"`
}

func toTask(id string, t taskJSON) mcp.Task {
	return mcp.Task{ID: id, Title: t.Title, Day: t.Day, Start: t.Start, End: t.End, Remind: t.Remind, Repeat: t.Repeat,
		List: t.List, Priority: t.Priority, DoneDay: t.DoneDay, NoteID: t.NoteID}
}

func isDone(t taskJSON, today string) bool {
	if t.DoneDay == nil {
		return false
	}
	return t.Repeat == "none" || *t.DoneDay == today
}

// lastOfMonth is the last day of d's month: a monthly task on the 31st falls on it in a shorter month.
func lastOfMonth(d time.Time) int {
	return time.Date(d.Year(), d.Month()+1, 0, 0, 0, 0, 0, time.UTC).Day()
}

// onDay says whether a task falls on the day (the app's rule: a repeating task from its first day on).
func onDay(t taskJSON, day string) bool {
	if t.Day == nil {
		return false
	}
	first, err1 := time.Parse("2006-01-02", *t.Day)
	d, err2 := time.Parse("2006-01-02", day)
	if err1 != nil || err2 != nil {
		return false
	}
	switch t.Repeat {
	case "daily":
		return !d.Before(first)
	case "weekdays":
		return !d.Before(first) && d.Weekday() != time.Saturday && d.Weekday() != time.Sunday
	case "weekly":
		return !d.Before(first) && d.Weekday() == first.Weekday()
	case "monthly":
		return !d.Before(first) && d.Day() == min(first.Day(), lastOfMonth(d))
	}
	return *t.Day == day
}

// match applies the list filter.
func match(t taskJSON, filter, today string) bool {
	done := isDone(t, today)
	switch filter {
	case "all":
		return true
	case "done":
		return done
	case "open":
		return !done
	case "today":
		if done || t.Day == nil {
			return false
		}
		// today's tasks and the one-off tasks that are late
		return onDay(t, today) || (t.Repeat == "none" && *t.Day < today)
	case "upcoming":
		return !done && t.Day != nil && t.Repeat == "none" && *t.Day > today
	}
	return !done
}

func (s *Service) loadTasks(ctx context.Context, scope permission.Scope) (map[string]taskJSON, []string, error) {
	out := map[string]taskJSON{}
	var order []string
	after := int64(0)
	for pages := 0; pages < 40; pages++ {
		page, err := s.items.List(ctx, scope, after, useritems.MaxPage)
		if err != nil {
			return nil, nil, err
		}
		for _, it := range page.Items {
			if it.Kind != useritems.KindTask || it.Deleted || len(it.Data) == 0 {
				continue
			}
			var t taskJSON
			if json.Unmarshal(it.Data, &t) != nil || t.Parent != nil { // steps are shown inside their task
				continue
			}
			out[it.ID] = t
			order = append(order, it.ID)
		}
		if !page.HasMore {
			break
		}
		after = page.Next
	}
	return out, order, nil
}

func (s *Service) ListTasks(ctx context.Context, user, filter, today string, limit int) ([]mcp.Task, error) {
	scope, err := scopeOf(user)
	if err != nil {
		return nil, mapErr(err)
	}
	all, order, err := s.loadTasks(ctx, scope)
	if err != nil {
		return nil, mapErr(err)
	}
	var out []mcp.Task
	for _, id := range order {
		if t := all[id]; match(t, filter, today) {
			out = append(out, toTask(id, t))
		}
	}
	sortTasks(out)
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

// sortTasks orders by day (tasks without one last), then start time (tasks without one last), then title.
func sortTasks(ts []mcp.Task) {
	rank := func(t mcp.Task) (string, int) {
		day, start := "9999-99-99", 1<<30
		if t.Day != nil {
			day = *t.Day
		}
		if t.Start != nil {
			start = *t.Start
		}
		return day, start
	}
	sort.SliceStable(ts, func(i, j int) bool {
		di, si := rank(ts[i])
		dj, sj := rank(ts[j])
		if di != dj {
			return di < dj
		}
		if si != sj {
			return si < sj
		}
		return ts[i].Title < ts[j].Title
	})
}

func (s *Service) put(ctx context.Context, scope permission.Scope, id string, t taskJSON) (mcp.Task, error) {
	raw, err := json.Marshal(t)
	if err != nil {
		return mcp.Task{}, err
	}
	if _, err := s.items.Put(ctx, scope, useritems.KindTask, id, raw); err != nil {
		return mcp.Task{}, mapErr(err)
	}
	return toTask(id, t), nil
}

func apply(t *taskJSON, in mcp.TaskInput) {
	if in.Title != nil {
		t.Title = strings.TrimSpace(*in.Title)
	}
	if in.ClearDay {
		t.Day, t.Start, t.End, t.Remind = nil, nil, nil, nil
	}
	if in.Day != nil {
		t.Day = in.Day
	}
	if in.Start != nil {
		t.Start = in.Start
	}
	if in.End != nil {
		t.End = in.End
	}
	if in.Remind != nil {
		t.Remind = in.Remind
	}
	if in.Repeat != nil {
		t.Repeat = *in.Repeat
	}
	if in.List != nil {
		t.List = strings.TrimSpace(*in.List)
	}
	if in.Priority != nil {
		t.Priority = *in.Priority
	}
	if in.NoteID != nil {
		t.NoteID = in.NoteID
		if *in.NoteID == "" {
			t.NoteID, t.ItemKey = nil, nil
		}
	}
}

func (s *Service) CreateTask(ctx context.Context, user string, in mcp.TaskInput) (mcp.Task, error) {
	scope, err := scopeOf(user)
	if err != nil {
		return mcp.Task{}, mapErr(err)
	}
	t := taskJSON{Repeat: "none", CreatedAt: time.Now().UnixMilli()}
	apply(&t, in)
	return s.put(ctx, scope, newUUID(), t)
}

func (s *Service) existing(ctx context.Context, scope permission.Scope, id string) (taskJSON, error) {
	it, err := s.items.Get(ctx, scope, useritems.KindTask, id)
	if err != nil {
		return taskJSON{}, mapErr(err)
	}
	var t taskJSON
	if json.Unmarshal(it.Data, &t) != nil || t.Parent != nil {
		return taskJSON{}, mcp.ErrNotFound
	}
	return t, nil
}

func (s *Service) UpdateTask(ctx context.Context, user, id string, in mcp.TaskInput) (mcp.Task, error) {
	scope, err := scopeOf(user)
	if err != nil {
		return mcp.Task{}, mapErr(err)
	}
	t, err := s.existing(ctx, scope, id)
	if err != nil {
		return mcp.Task{}, err
	}
	apply(&t, in)
	return s.put(ctx, scope, strings.ToLower(id), t)
}

func (s *Service) CompleteTask(ctx context.Context, user, id string, done bool, today string) (mcp.Task, error) {
	scope, err := scopeOf(user)
	if err != nil {
		return mcp.Task{}, mapErr(err)
	}
	t, err := s.existing(ctx, scope, id)
	if err != nil {
		return mcp.Task{}, err
	}
	if done {
		t.DoneDay = &today
	} else {
		t.DoneDay = nil
	}
	return s.put(ctx, scope, strings.ToLower(id), t)
}
