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
		return day.Day() == start.Day()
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

// Due says whether this task's reminder is due at localNow (the person's local time): the day is
// today, it is not done, it has a time and a reminder, and the reminder time passed less than
// Window ago. The key is the same for the whole day, so a reminder is sent once.
func Due(id string, t Task, localNow time.Time) (key string, ok bool) {
	if t.Parent != nil || t.Start == nil || t.Remind == nil || t.Day == nil {
		return "", false
	}
	today := time.Date(localNow.Year(), localNow.Month(), localNow.Day(), 0, 0, 0, 0, time.UTC)
	todayStr := today.Format("2006-01-02")
	if !t.onDay(today) || t.doneOn(todayStr) {
		return "", false
	}
	at := today.Add(time.Duration(*t.Start-*t.Remind) * time.Minute)
	local := time.Date(localNow.Year(), localNow.Month(), localNow.Day(), 0, 0, 0, 0, localNow.Location()).
		Add(at.Sub(today))
	since := localNow.Sub(local)
	if since < 0 || since >= Window {
		return "", false
	}
	return id + ":" + todayStr, true
}
