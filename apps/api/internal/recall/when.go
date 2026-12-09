package recall

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Range is a span of time a question talks about, found in its words.
type Range struct {
	From  time.Time `json:"from"`
	To    time.Time `json:"to"`    // exclusive
	Label string    `json:"label"` // the words that were understood, as the person wrote them
}

var monthWord = regexp.MustCompile(`(?:^|[^\p{L}\p{N}])tháng\s+(\d{1,2})(?:[^\p{L}\p{N}]|$)`)

// phrases are checked in order, so "tuần trước" is seen before "tuần".
var phrases = []struct {
	words []string
	span  func(now time.Time) (time.Time, time.Time)
}{
	{[]string{"hôm qua", "hom qua", "yesterday"}, func(n time.Time) (time.Time, time.Time) {
		d := day(n).AddDate(0, 0, -1)
		return d, d.AddDate(0, 0, 1)
	}},
	{[]string{"hôm nay", "hom nay", "today"}, func(n time.Time) (time.Time, time.Time) {
		d := day(n)
		return d, d.AddDate(0, 0, 1)
	}},
	{[]string{"tuần trước", "tuần rồi", "tuần qua", "tuan truoc", "tuan roi", "last week"}, func(n time.Time) (time.Time, time.Time) {
		w := weekStart(n).AddDate(0, 0, -7)
		return w, w.AddDate(0, 0, 7)
	}},
	{[]string{"tuần này", "tuan nay", "this week"}, func(n time.Time) (time.Time, time.Time) {
		w := weekStart(n)
		return w, w.AddDate(0, 0, 7)
	}},
	{[]string{"tháng trước", "tháng rồi", "tháng qua", "thang truoc", "thang roi", "last month"}, func(n time.Time) (time.Time, time.Time) {
		m := monthStart(n).AddDate(0, -1, 0)
		return m, m.AddDate(0, 1, 0)
	}},
	{[]string{"tháng này", "thang nay", "this month"}, func(n time.Time) (time.Time, time.Time) {
		m := monthStart(n)
		return m, m.AddDate(0, 1, 0)
	}},
}

var englishMonths = map[string]int{
	"january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6, "july": 7,
	"august": 8, "september": 9, "october": 10, "november": 11, "december": 12,
}

// ParseWhen finds a time in a question: "hôm qua", "tuần trước", "tháng 10", "last month". now carries
// the person's time zone. ok is false when the question names no time (a vague "bữa trước" is not a
// time: it does not narrow the search). Only the first time found counts.
func ParseWhen(text string, now time.Time) (r Range, ok bool) {
	low := strings.ToLower(text)
	for _, p := range phrases {
		for _, w := range p.words {
			if i := strings.Index(low, w); i >= 0 && boundary(low, i, i+len(w)) {
				from, to := p.span(now)
				return Range{From: from, To: to, Label: text[i : i+len(w)]}, true
			}
		}
	}
	if m := monthWord.FindStringSubmatchIndex(low); m != nil {
		n, _ := strconv.Atoi(low[m[2]:m[3]])
		if n >= 1 && n <= 12 {
			return monthRange(now, n, "tháng "+strconv.Itoa(n)), true
		}
	}
	for name, n := range englishMonths {
		if i := strings.Index(low, name); i >= 0 && boundary(low, i, i+len(name)) {
			return monthRange(now, n, text[i:i+len(name)]), true
		}
	}
	return Range{}, false
}

// monthRange is month n of this year, or of last year when that month has not come yet.
func monthRange(now time.Time, n int, label string) Range {
	y := now.Year()
	if n > int(now.Month()) {
		y--
	}
	from := time.Date(y, time.Month(n), 1, 0, 0, 0, 0, now.Location())
	return Range{From: from, To: from.AddDate(0, 1, 0), Label: label}
}

// boundary reports whether low[i:j] stands alone as a phrase (not inside a longer word).
func boundary(low string, i, j int) bool {
	letter := func(b byte) bool { return b >= 'a' && b <= 'z' || b >= '0' && b <= '9' || b >= 0x80 }
	return (i == 0 || !letter(low[i-1])) && (j >= len(low) || !letter(low[j]))
}

func day(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, t.Location())
}

// weekStart is the Monday of t's week.
func weekStart(t time.Time) time.Time {
	d := day(t)
	return d.AddDate(0, 0, -((int(d.Weekday()) + 6) % 7))
}

func monthStart(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, t.Location())
}
