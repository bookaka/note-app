package useritems

import (
	"encoding/json"
	"testing"
)

func str(s string) *string { return &s }
func num(n int) *int       { return &n }

const parentID = "0b6c2c34-6a56-4d52-9d3e-0f1c0a1b2c3d"

func base() taskData {
	return taskData{Title: "Họp", Day: str("2026-11-26"), Start: num(540), Repeat: "none", CreatedAt: 1}
}

func TestTaskCheck(t *testing.T) {
	cases := []struct {
		name string
		edit func(d *taskData)
		ok   bool
	}{
		{"plain task", func(d *taskData) {}, true},
		{"weekdays", func(d *taskData) { d.Repeat = "weekdays" }, true},
		{"monthly", func(d *taskData) { d.Repeat = "monthly" }, true},
		{"unknown repeat", func(d *taskData) { d.Repeat = "yearly" }, false},
		{"empty title", func(d *taskData) { d.Title = "  " }, false},
		{"time without a day", func(d *taskData) { d.Day = nil }, false},
		{"end before start", func(d *taskData) { d.End = num(500) }, false},
		{"remind without a start", func(d *taskData) { d.Start = nil; d.Remind = num(15) }, false},
		{"order in range", func(d *taskData) { d.Order = num(7) }, true},
		{"order out of range", func(d *taskData) { d.Order = num(-1) }, false},
		{"step of a task", func(d *taskData) {
			*d = taskData{Title: "Đặt vé", Repeat: "none", CreatedAt: 1, Parent: str(parentID)}
		}, true},
		{"step with a bad parent id", func(d *taskData) {
			*d = taskData{Title: "x", Repeat: "none", CreatedAt: 1, Parent: str("nope")}
		}, false},
		{"step with its own day", func(d *taskData) {
			*d = taskData{Title: "x", Repeat: "none", CreatedAt: 1, Parent: str(parentID), Day: str("2026-11-26")}
		}, false},
		{"step that repeats", func(d *taskData) {
			*d = taskData{Title: "x", Repeat: "daily", CreatedAt: 1, Parent: str(parentID)}
		}, false},
	}
	for _, c := range cases {
		d := base()
		c.edit(&d)
		if got := d.check(); got != c.ok {
			t.Errorf("%s: check() = %v, want %v", c.name, got, c.ok)
		}
	}
}

func TestTaskKindRefusesUnknownFields(t *testing.T) {
	good := json.RawMessage(`{"title":"a","day":null,"start":null,"end":null,"remind":null,"repeat":"none","list":"","priority":false,"done_day":null,"note_id":null,"item_key":null,"parent":null,"order":null,"created_at":1}`)
	if _, _, err := check(KindTask, parentID, good); err != nil {
		t.Fatalf("a task with every known field: %v", err)
	}
	bad := json.RawMessage(`{"title":"a","repeat":"none","created_at":1,"colour":"red"}`)
	if _, _, err := check(KindTask, parentID, bad); err == nil {
		t.Fatal("an unknown field was accepted")
	}
}

func TestPageKind(t *testing.T) {
	child := "5f0a3c1e-1111-4222-8333-444455556666"
	ok := json.RawMessage(`{"parent":"` + parentID + `"}`)
	if _, out, err := check(KindPage, child, ok); err != nil || string(out) != string(ok) {
		t.Fatalf("a sub-page under another note: %s, %v", out, err)
	}
	for name, raw := range map[string]string{
		"itself":        `{"parent":"` + child + `"}`,
		"no parent":     `{}`,
		"not a uuid":    `{"parent":"abc"}`,
		"unknown field": `{"parent":"` + parentID + `","x":1}`,
	} {
		if _, _, err := check(KindPage, child, json.RawMessage(raw)); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestStyleKind(t *testing.T) {
	id := "5f0a3c1e-1111-4222-8333-444455556666"
	for name, raw := range map[string]string{
		"colour and icon": `{"color":"teal","icon":"📚"}`,
		"colour only":     `{"color":"red","icon":""}`,
		"icon only":       `{"color":"","icon":"⭐"}`,
	} {
		if _, _, err := check(KindStyle, id, json.RawMessage(raw)); err != nil {
			t.Errorf("%s refused: %v", name, err)
		}
	}
	for name, raw := range map[string]string{
		"nothing":       `{"color":"","icon":""}`,
		"unknown color": `{"color":"chartreuse","icon":""}`,
		"long icon":     `{"color":"","icon":"123456789"}`,
		"extra field":   `{"color":"red","icon":"","x":1}`,
	} {
		if _, _, err := check(KindStyle, id, json.RawMessage(raw)); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestDoneKindNamesItsTaskAndDayInTheID(t *testing.T) {
	const task = "5f0a3c1e-1111-4222-8333-444455556666"
	const id = "5f0a3c1e-1111-4222-8333-444420261223"
	good := json.RawMessage(`{"task":"` + task + `","day":"2026-12-23"}`)
	if _, out, err := check(KindDone, id, good); err != nil || string(out) != string(good) {
		t.Fatalf("a completed day: %s, %v", out, err)
	}
	for name, c := range map[string][2]string{
		"another day's id": {"5f0a3c1e-1111-4222-8333-444420261224", string(good)},
		"no such day":      {"5f0a3c1e-1111-4222-8333-444420260230", `{"task":"` + task + `","day":"2026-02-30"}`},
		"no day":           {id, `{"task":"` + task + `"}`},
		"no task":          {id, `{"task":"x","day":"2026-12-23"}`},
		"unknown field":    {id, `{"task":"` + task + `","day":"2026-12-23","x":1}`},
	} {
		if _, _, err := check(KindDone, c[0], json.RawMessage(c[1])); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}
