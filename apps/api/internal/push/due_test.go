package push

import (
	"testing"
	"time"
)

func str(s string) *string { return &s }
func num(n int) *int       { return &n }

func at(h, m int) time.Time { return time.Date(2026, 11, 26, h, m, 0, 0, time.UTC) }

func TestDueWindow(t *testing.T) {
	task := Task{Title: "Meeting", Day: str("2026-11-26"), Start: num(9 * 60), Remind: num(15), Repeat: "none"}
	for _, c := range []struct {
		h, m int
		want bool
	}{{8, 44, false}, {8, 45, true}, {8, 49, true}, {8, 50, false}, {10, 0, false}} {
		if _, ok := Due("t1", task, at(c.h, c.m)); ok != c.want {
			t.Errorf("%02d:%02d: due = %v, want %v", c.h, c.m, ok, c.want)
		}
	}
	if k, _ := Due("t1", task, at(8, 46)); k != "t1:2026-11-26" {
		t.Errorf("key = %q", k)
	}
}

func TestDueSkips(t *testing.T) {
	now := at(8, 46)
	base := Task{Day: str("2026-11-26"), Start: num(540), Remind: num(15), Repeat: "none"}
	cases := map[string]func(Task) Task{
		"done":        func(x Task) Task { x.DoneDay = str("2026-11-26"); return x },
		"a step":      func(x Task) Task { x.Parent = str("p"); return x },
		"no reminder": func(x Task) Task { x.Remind = nil; return x },
		"no time":     func(x Task) Task { x.Start = nil; return x },
		"other day":   func(x Task) Task { x.Day = str("2026-11-27"); return x },
	}
	for name, mod := range cases {
		if _, ok := Due("t", mod(base), now); ok {
			t.Errorf("%s was due", name)
		}
	}
}

func TestDueRepeats(t *testing.T) {
	now := at(8, 46) // a Thursday
	for repeat, want := range map[string]bool{"daily": true, "weekdays": true, "weekly": true, "monthly": false} {
		task := Task{Day: str("2026-11-19"), Start: num(540), Remind: num(15), Repeat: repeat} // a Thursday, the 19th
		_, ok := Due("t", task, now)
		if ok != want {
			t.Errorf("%s: due = %v, want %v", repeat, ok, want)
		}
	}
	// a repeat is done only on the day it was completed
	task := Task{Day: str("2026-11-19"), Start: num(540), Remind: num(15), Repeat: "daily", DoneDay: str("2026-11-25")}
	if _, ok := Due("t", task, now); !ok {
		t.Error("yesterday's completion hid today's reminder")
	}
}

func TestDueInThePersonsTimeZone(t *testing.T) {
	hcm, err := time.LoadLocation("Asia/Ho_Chi_Minh")
	if err != nil {
		t.Skip("no tz data")
	}
	task := Task{Day: str("2026-11-26"), Start: num(540), Remind: num(0), Repeat: "none"}
	// 09:02 in Ho Chi Minh is 02:02 UTC: due there, not when read as UTC
	local := time.Date(2026, 11, 26, 2, 2, 0, 0, time.UTC).In(hcm)
	if _, ok := Due("t", task, local); !ok {
		t.Error("not due at 09:02 local")
	}
	if _, ok := Due("t", task, time.Date(2026, 11, 26, 2, 2, 0, 0, time.UTC)); ok {
		t.Error("due at 02:02 read as UTC")
	}
}
