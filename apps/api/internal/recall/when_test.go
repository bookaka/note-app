package recall

import (
	"testing"
	"time"
)

func TestTimeWordsInAQuestion(t *testing.T) {
	loc := time.FixedZone("ICT", 7*3600)
	now := time.Date(2026, 12, 9, 15, 30, 0, 0, loc) // a Wednesday
	d := func(y int, m time.Month, dd int) time.Time { return time.Date(y, m, dd, 0, 0, 0, 0, loc) }
	cases := []struct {
		q        string
		from, to time.Time
		ok       bool
	}{
		{"hôm qua tôi ghi gì", d(2026, 12, 8), d(2026, 12, 9), true},
		{"Hôm nay làm gì", d(2026, 12, 9), d(2026, 12, 10), true},
		{"tuần trước tôi note về thuê nhà", d(2026, 11, 30), d(2026, 12, 7), true},
		{"what did I write this week", d(2026, 12, 7), d(2026, 12, 14), true},
		{"hồi tháng trước", d(2026, 11, 1), d(2026, 12, 1), true},
		{"ghi chú hồi tháng 10", d(2026, 10, 1), d(2026, 11, 1), true},
		{"tháng 12 có gì", d(2026, 12, 1), d(2027, 1, 1), true},
		{"notes from March", d(2026, 3, 1), d(2026, 4, 1), true},
		{"bữa trước tôi ghi gì", time.Time{}, time.Time{}, false},
		{"tháng 13", time.Time{}, time.Time{}, false},
		{"mayday", time.Time{}, time.Time{}, false}, // "may" inside a word is not a month
	}
	for _, c := range cases {
		r, ok := ParseWhen(c.q, now)
		if ok != c.ok || (ok && (!r.From.Equal(c.from) || !r.To.Equal(c.to))) {
			t.Errorf("%q: got %v %v..%v, want %v %v..%v", c.q, ok, r.From, r.To, c.ok, c.from, c.to)
		}
	}
}

func TestAMonthThatHasNotComeYetMeansLastYear(t *testing.T) {
	now := time.Date(2026, 2, 10, 9, 0, 0, 0, time.UTC)
	r, ok := ParseWhen("hồi tháng 11", now)
	if !ok || r.From != time.Date(2025, 11, 1, 0, 0, 0, 0, time.UTC) {
		t.Fatalf("got %v %v", ok, r)
	}
}

func TestOnlyTheWordsOfTheSubjectAreSearched(t *testing.T) {
	got := queryTerms("Bữa trước tôi ghi gì về tiền thuê nhà 5 triệu?")
	want := []string{"tiền", "thuê", "nhà", "5", "triệu"}
	if len(got) != len(want) {
		t.Fatalf("got %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("got %v", got)
		}
	}
	if len(queryTerms("a | b & c ! (d)")) != 0 {
		t.Fatalf("tsquery syntax got through: %v", queryTerms("a | b & c ! (d)"))
	}
}
