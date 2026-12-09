//go:build integration

package httpapi_test

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
)

type itemPage struct {
	Items []struct {
		Kind    string         `json:"kind"`
		ID      string         `json:"id"`
		Data    map[string]any `json:"data"`
		Deleted bool           `json:"deleted"`
		Seq     int64          `json:"seq"`
	} `json:"items"`
	Next    int64 `json:"next_after"`
	HasMore bool  `json:"has_more"`
}

func (e notesEnv) items(t *testing.T, who []string, after int64, limit int) itemPage {
	t.Helper()
	q := fmt.Sprintf("/v1/me/items?after=%d", after)
	if limit > 0 {
		q += fmt.Sprintf("&limit=%d", limit)
	}
	resp := e.client.Do("GET", q, nil, who...)
	if resp.Status != 200 {
		t.Fatalf("items: %d %s", resp.Status, resp.Body)
	}
	var p itemPage
	resp.JSON(t, &p)
	return p
}

func (e notesEnv) putItem(who []string, kind, id string, data map[string]any) int {
	return e.client.Do("PUT", "/v1/me/items/"+kind+"/"+id, map[string]any{"data": data}, who...).Status
}

const (
	itemA = "aaaaaaaa-1111-4111-8111-111111111111"
	itemB = "bbbbbbbb-2222-4222-8222-222222222222"
)

// P12: a person's reminders, pins and templates follow them between devices, and only them.
func TestUserItemsSyncBetweenOnePersonsDevices(t *testing.T) {
	e := newNotesEnv(t)
	if st := e.putItem(e.alice, "reminder", itemA, map[string]any{"note_id": noteA, "at": 1700000000000, "repeat": "daily"}); st != 200 {
		t.Fatalf("put reminder: %d", st)
	}
	if st := e.putItem(e.alice, "pin", noteA, map[string]any{"at": 5}); st != 200 {
		t.Fatalf("put pin: %d", st)
	}
	body := base64.StdEncoding.EncodeToString([]byte{1, 2, 3})
	if st := e.putItem(e.alice, "template", itemB, map[string]any{"name": " Họp ", "body": body}); st != 200 {
		t.Fatalf("put template: %d", st)
	}
	p := e.items(t, e.alice, 0, 0)
	if len(p.Items) != 3 || p.HasMore || p.Items[2].Data["name"] != "Họp" {
		t.Fatalf("list: %+v", p)
	}
	// Bob sees none of it, and cannot remove it.
	if q := e.items(t, e.bob, 0, 0); len(q.Items) != 0 {
		t.Errorf("bob sees %+v", q)
	}
	e.client.Do("DELETE", "/v1/me/items/reminder/"+itemA, nil, e.bob...)
	// Alice's other device continues from the cursor: a change and a removal.
	cursor := p.Next
	e.putItem(e.alice, "reminder", itemA, map[string]any{"note_id": noteA, "at": 1700000000001, "repeat": "none"})
	if resp := e.client.Do("DELETE", "/v1/me/items/pin/"+noteA, nil, e.alice...); resp.Status != 204 {
		t.Fatalf("delete: %d", resp.Status)
	}
	if resp := e.client.Do("DELETE", "/v1/me/items/pin/"+itemB, nil, e.alice...); resp.Status != 204 {
		t.Errorf("deleting a missing item: %d", resp.Status)
	}
	q := e.items(t, e.alice, cursor, 0)
	if len(q.Items) != 2 || q.Items[0].Kind != "reminder" || q.Items[0].Data["repeat"] != "none" ||
		q.Items[1].Kind != "pin" || !q.Items[1].Deleted || q.Items[1].Data != nil {
		t.Errorf("after the cursor: %+v", q)
	}
	// Paging.
	first := e.items(t, e.alice, 0, 1)
	if len(first.Items) != 1 || !first.HasMore {
		t.Errorf("page: %+v", first)
	}

	// Shapes are checked.
	for _, bad := range []struct {
		kind, id string
		data     map[string]any
	}{
		{"reminder", itemA, map[string]any{"note_id": "x", "at": 1, "repeat": "none"}},
		{"reminder", itemA, map[string]any{"note_id": noteA, "at": 1, "repeat": "hourly"}},
		{"reminder", itemA, map[string]any{"note_id": noteA, "at": 1, "repeat": "none", "extra": 1}},
		{"pin", itemA, map[string]any{"at": 0}},
		{"template", itemA, map[string]any{"name": "", "body": body}},
		{"template", itemA, map[string]any{"name": "x", "body": "%%%"}},
		{"secret", itemA, map[string]any{"at": 1}},
		{"pin", "not-a-uuid", map[string]any{"at": 1}},
	} {
		if st := e.putItem(e.alice, bad.kind, bad.id, bad.data); st != 400 {
			t.Errorf("%s %v: %d", bad.kind, bad.data, st)
		}
	}
}

// Concurrent writes of one person become visible in sequence order: a device that read up to a
// cursor never misses a write that committed later with a smaller number.
func TestUserItemCursorsNeverSkipConcurrentWrites(t *testing.T) {
	e := newNotesEnv(t)
	var wg sync.WaitGroup
	seen := map[string]bool{}
	var cursor int64
	var mu sync.Mutex
	stop := make(chan struct{})
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		for {
			select {
			case <-stop:
				return
			default:
			}
			// Not e.items: t.Fatalf must not run outside the test's goroutine.
			mu.Lock()
			after := cursor
			mu.Unlock()
			resp := e.client.Do("GET", fmt.Sprintf("/v1/me/items?after=%d", after), nil, e.alice...)
			if resp.Status != 200 {
				continue
			}
			var p itemPage
			if json.Unmarshal(resp.Body, &p) != nil {
				continue
			}
			mu.Lock()
			for _, it := range p.Items {
				seen[it.ID] = true
			}
			cursor = p.Next
			mu.Unlock()
		}
	}()
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			id := fmt.Sprintf("cccccccc-0000-4000-8000-%012d", i)
			if st := e.putItem(e.alice, "pin", id, map[string]any{"at": i + 1}); st != 200 {
				t.Errorf("put %d: %d", i, st)
			}
		}(i)
	}
	wg.Wait()
	close(stop)
	<-readerDone
	p := e.items(t, e.alice, cursor, 0)
	for _, it := range p.Items {
		seen[it.ID] = true
	}
	if len(seen) != 40 {
		t.Errorf("a reader following the cursor saw %d of 40 writes", len(seen))
	}
}

// P14: tasks are validated like the app validates them, and carry between devices.
func TestUserItemsKeepTasksAndRefuseNonsense(t *testing.T) {
	e := newNotesEnv(t)
	ok := map[string]any{
		"title": "  Gọi khách ABC ", "day": "2026-11-26", "start": 540, "end": 600, "remind": 15,
		"repeat": "none", "list": "Công việc", "priority": true, "done_day": nil,
		"note_id": noteA, "item_key": "3737771221:13", "created_at": 1795543994371,
	}
	if st := e.putItem(e.alice, "task", itemA, ok); st != 200 {
		t.Fatalf("put task: %d", st)
	}
	p := e.items(t, e.alice, 0, 0)
	if len(p.Items) != 1 || p.Items[0].Kind != "task" || p.Items[0].Data["title"] != "Gọi khách ABC" || p.Items[0].Data["note_id"] != noteA {
		t.Fatalf("list: %+v", p)
	}
	if q := e.items(t, e.bob, 0, 0); len(q.Items) != 0 {
		t.Errorf("bob sees alice's task: %+v", q)
	}
	// A task with no date or time is fine, as is a repeating one.
	free := map[string]any{"title": "Đọc sách", "day": nil, "start": nil, "end": nil, "remind": nil, "repeat": "daily",
		"list": "", "priority": false, "done_day": nil, "note_id": nil, "item_key": nil, "created_at": 1}
	if st := e.putItem(e.alice, "task", itemB, free); st != 200 {
		t.Errorf("put free task: %d", st)
	}
	with := func(k string, v any) map[string]any {
		m := map[string]any{}
		for key, val := range ok {
			m[key] = val
		}
		m[k] = v
		return m
	}
	if st := e.putItem(e.alice, "task", itemB, with("item_key", nil)); st != 200 {
		t.Errorf("a task may point at a note alone: %d", st)
	}
	for name, bad := range map[string]map[string]any{
		"empty title":         with("title", "   "),
		"end before start":    with("end", 500),
		"end without start":   with("start", nil),
		"time without day":    with("day", nil),
		"bad day":             with("day", "2026-02-30"),
		"minute out of range": with("start", 1500),
		"reminder no start":   with("remind", 5),
		"unknown repeat":      with("repeat", "yearly"),
		"item without note":   with("note_id", nil),
		"bad item key":        with("item_key", "abc"),
		"no creation time":    with("created_at", 0),
		"extra field":         with("secret", "x"),
	} {
		if name == "reminder no start" {
			bad = with("start", nil)
			bad["end"] = nil
			bad["remind"] = 5
		}
		if st := e.putItem(e.alice, "task", itemA, bad); st != 400 {
			t.Errorf("%s: %d", name, st)
		}
	}
	if resp := e.client.Do("DELETE", "/v1/me/items/task/"+itemA, nil, e.alice...); resp.Status != 204 {
		t.Errorf("delete task: %d", resp.Status)
	}
}
