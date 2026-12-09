package recall

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestASmallNoteIsOnePassageAndKeepsItsHeading(t *testing.T) {
	got := Split("Thuê nhà", "## Tiền\n\nChủ nhà tăng lên 5 triệu.\n\n- hạn trả ngày 5\n")
	if len(got) != 1 || got[0].Heading != "Tiền" || !strings.Contains(got[0].Content, "5 triệu") || !strings.Contains(got[0].Content, "hạn trả") {
		t.Fatalf("got %+v", got)
	}
}

func TestAHeadingStartsANewPassage(t *testing.T) {
	got := Split("T", "# A\n\nmột\n\n# B\n\nhai\n")
	if len(got) != 2 || got[0].Heading != "A" || got[1].Heading != "B" || got[0].Seq != 0 || got[1].Seq != 1 {
		t.Fatalf("got %+v", got)
	}
}

func TestANoteWithOnlyATitleCanStillBeFound(t *testing.T) {
	got := Split("Số tài khoản", "")
	if len(got) != 1 || got[0].Content != "Số tài khoản" {
		t.Fatalf("got %+v", got)
	}
	if len(Split("", "  \n")) != 0 {
		t.Fatal("an empty note must give no passage")
	}
}

func TestALongNoteIsCutAtWordsAndNothingIsLost(t *testing.T) {
	sentence := "Hôm nay mình ghi lại một ý khá dài về chuyện thuê nhà. "
	body := strings.Repeat(sentence, 60) // about 3,300 characters in one block
	got := Split("Dài", body)
	if len(got) < 3 {
		t.Fatalf("want several passages, got %d", len(got))
	}
	for _, c := range got {
		if n := utf8.RuneCountInString(c.Content); n > MaxChars {
			t.Fatalf("passage of %d characters", n)
		}
		if !utf8.ValidString(c.Content) {
			t.Fatal("a letter was cut in half")
		}
		if !strings.HasPrefix(c.Content, "Hôm") && !strings.HasPrefix(c.Content, "nhà.") && !strings.Contains(c.Content, "Hôm nay") {
			t.Fatalf("a passage starts in the middle of nowhere: %q", c.Content[:20])
		}
	}
	joined := strings.Join(contents(got), " ")
	if strings.Count(joined, "thuê nhà") < 60 {
		t.Fatalf("text was lost: %d", strings.Count(joined, "thuê nhà"))
	}
}

func TestACodeFenceStaysTogetherEvenWithBlankLines(t *testing.T) {
	got := Split("c", "```\na\n\nb\n```\n")
	if len(got) != 1 || !strings.Contains(got[0].Content, "a\n\nb") {
		t.Fatalf("got %+v", got)
	}
}

func TestAHugeNoteIsBounded(t *testing.T) {
	got := Split("x", strings.Repeat("một đoạn khá dài để lấp đầy chỗ trống.\n\n", 20000))
	if len(got) != MaxChunksPerNote {
		t.Fatalf("got %d passages", len(got))
	}
}

func TestThePassageTextCarriesTheTitleAndHeading(t *testing.T) {
	if got := PassageText("Thuê nhà", Chunk{Heading: "Tiền", Content: "5 triệu"}); got != "Thuê nhà - Tiền\n5 triệu" {
		t.Fatalf("got %q", got)
	}
	if got := PassageText("", Chunk{Content: "x"}); got != "x" {
		t.Fatalf("got %q", got)
	}
}

func contents(cs []Chunk) []string {
	out := make([]string, len(cs))
	for i, c := range cs {
		out[i] = c.Content
	}
	return out
}
