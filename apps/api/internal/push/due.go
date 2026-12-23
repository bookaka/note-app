// Package push sends a task's reminder to the browsers a person has allowed, also when the page is
// closed (Web Push). The tasks are the person's own items; their days and times are "floating" (a
// day and minutes since local midnight), so each browser says which time zone to read them in.
package push

import (
	"encoding/json"
	"time"
)

// Window is how long after its time a reminder may still be sent (a restart or a slow tick does
// not lose it, and opening the app late does not replay the day).
const Window = 5 * time.Minute

// Task is the part of a person's task item the reminders need.
type Task struct {
	Title   string  `json:"title"`
	Day     *string `json:"day"`
	Start   *int    `json:"start"`
	Remind  *int    `json:"remind"`
	Repeat  string  `json:"repeat"`
	DoneDay *string `json:"done_day"`
	Parent  *string `json:"parent"`
}

// ParseTask reads a task item's data.
func ParseTask(data []byte) (Task, bool) {
	var t Task
	if json.Unmarshal(data, &t) != nil || t.Day == nil {
		return Task{}, false
	}
	return t, true
}

func parseDay(s string) (time.Time, bool) {
	d, err := time.Parse("2006-01-02", s)
	return d, err == nil
}

// onDay is the app's isOnDay: a task's own day, or a day its repeat reaches (on or after its start).
func (t Task) onDay(day time.Time) bool {
	start, ok := parseDay(*t.Day)
	if !ok {
		return false
	}
	if t.Repeat == "" || t.Repeat == "none" {
		return day.Equal(start)
	}
	if day.Before(start) {
		return false
	}
	switch t.Repeat {
	case "daily":
		return true
	case "weekdays":
		return day.Weekday() >= time.Monday && day.Weekday() <= time.Friday
	case "monthly":
		// a month without that day (the 31st) has it on its last day
		last := time.Date(day.Year(), day.Month()+1, 0, 0, 0, 0, 0, time.UTC).Day()
		return day.Day() == min(start.Day(), last)
	default: // weekly
		return day.Weekday() == start.Weekday()
	}
}

// doneOn is the app's isDoneOn.
func (t Task) doneOn(day string) bool {
	if t.DoneDay == nil {
		return false
	}
	return t.Repeat == "" || t.Repeat == "none" || *t.DoneDay == day
}

// maxLeadDays is how many days before its task a reminder can come: up to a week (10080 minutes),
// and one more day for a task that starts just after midnight.
const maxLeadDays = 8

// Due says whether this task's reminder is due at localNow (the person's local time): it falls on
// today or on a day soon enough for its reminder to come today ("one day before"), it is not done
// then, it has a time and a reminder, and the reminder time passed less than Window ago. The key
// names the task's day, so each day's reminder is sent once.
func Due(id string, t Task, localNow time.Time) (key string, ok bool) {
	if t.Parent != nil || t.Start == nil || t.Remind == nil || t.Day == nil {
		return "", false
	}
	y, m, d := localNow.Date()
	for lead := 0; lead <= maxLeadDays; lead++ {
		at := time.Date(y, m, d+lead, 0, *t.Start-*t.Remind, 0, 0, localNow.Location())
		if since := localNow.Sub(at); since < 0 || since >= Window {
			continue
		}
		day := time.Date(y, m, d+lead, 0, 0, 0, 0, time.UTC)
		dayStr := day.Format("2006-01-02")
		if t.onDay(day) && !t.doneOn(dayStr) {
			return id + ":" + dayStr, true
		}
	}
	return "", false
}
