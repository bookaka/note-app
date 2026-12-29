package mdnote

import (
	"strings"
	"testing"

	"note/api/internal/yjs"
)

func mustUpdate(t *testing.T, md string) []byte {
	t.Helper()
	up, err := ToUpdate(md)
	if err != nil {
		t.Fatal(err)
	}
	return up
}

func read(t *testing.T, parts ...[]byte) string {
	t.Helper()
	md, err := ToMarkdown(parts)
	if err != nil {
		t.Fatal(err)
	}
	return md
}

func TestRoundTrip(t *testing.T) {
	files := []string{"basics", "blocks", "edges"}
	for _, name := range files {
		src := readCase(t, name)
		once := read(t, mustUpdate(t, src))
		twice := read(t, mustUpdate(t, once))
		// Writing what was read must change nothing: the agent can read a note, edit the text and
		// put it back without damaging blocks it did not touch.
		if once != twice {
			t.Errorf("%s: Markdown is not stable\n--- first\n%s\n--- second\n%s", name, once, twice)
		}
		for _, want := range map[string][]string{
			"basics": {"# Kế hoạch tuần", "**đậm**", "*nghiêng*", "- [ ] việc chưa làm", "- [x] việc đã xong", "1. bước một", "```go"},
			"blocks": {"| Tên | SL |", "> [!WARNING]", "<details>", "<summary>Chi tiết nghiên cứu</summary>"},
			"edges":  {"3. bắt đầu từ ba", "![ảnh](https://example.test/a.png)", "- [x] **đậm** trong việc"},
		}[name] {
			if !strings.Contains(once, want) {
				t.Errorf("%s: output lacks %q\n%s", name, want, once)
			}
		}
	}
}

func TestAppendKeepsWhatWasThere(t *testing.T) {
	base := mustUpdate(t, "# Tiêu đề\n\nĐoạn đầu.\n")
	add, err := AppendMarkdown([][]byte{base}, "## Thêm\n\n- [ ] việc mới\n")
	if err != nil {
		t.Fatal(err)
	}
	if err := yjs.New().Validate(add); err != nil {
		t.Fatal(err)
	}
	got := read(t, base, add)
	if !strings.Contains(got, "Đoạn đầu.") || !strings.Contains(got, "## Thêm") || !strings.Contains(got, "- [ ] việc mới") {
		t.Fatalf("append lost or missed content:\n%s", got)
	}
	if strings.Index(got, "Đoạn đầu.") > strings.Index(got, "## Thêm") {
		t.Fatalf("appended text is not at the end:\n%s", got)
	}
}

func TestAppendMergesWithAnotherDevicesEdit(t *testing.T) {
	base := mustUpdate(t, "# A\n")
	one, _ := AppendMarkdown([][]byte{base}, "từ agent một")
	two, _ := AppendMarkdown([][]byte{base}, "từ agent hai")
	got := read(t, base, one, two)
	if !strings.Contains(got, "từ agent một") || !strings.Contains(got, "từ agent hai") {
		t.Fatalf("concurrent appends were not both kept:\n%s", got)
	}
	// in any order the same result
	if other := read(t, base, two, one); other != got {
		t.Fatalf("order changed the result:\n%s\n---\n%s", got, other)
	}
}

func TestReplaceSection(t *testing.T) {
	base := mustUpdate(t, "# Kế hoạch\n\nmở đầu\n\n## Việc\n\ncũ một\n\ncũ hai\n\n### Con\n\ngiữ?\n\n## Kết\n\nxong\n")
	up, err := ReplaceSection([][]byte{base}, "việc", "mới một\n\n- a\n- b")
	if err != nil {
		t.Fatal(err)
	}
	got := read(t, base, up)
	for _, gone := range []string{"cũ một", "cũ hai", "giữ?", "### Con"} {
		if strings.Contains(got, gone) {
			t.Errorf("%q should have been replaced:\n%s", gone, got)
		}
	}
	for _, kept := range []string{"# Kế hoạch", "mở đầu", "## Việc", "mới một", "- a", "## Kết", "xong"} {
		if !strings.Contains(got, kept) {
			t.Errorf("%q should be kept:\n%s", kept, got)
		}
	}
	if _, err := ReplaceSection([][]byte{base}, "không có", "x"); err != ErrSectionNotFound {
		t.Errorf("missing section: %v", err)
	}
	heads, _ := Headings([][]byte{base})
	if len(heads) != 4 || heads[2] != "### Con" {
		t.Errorf("headings: %v", heads)
	}
}

// A link to another note is the text [[Title]] (the app finds the note by its title), so it must
// come through Markdown as it is: not escaped, not turned into a Markdown link.
func TestNoteLinksStayAsWritten(t *testing.T) {
	src := "Xem [[Từ điển AWS | 1. Compute]] và [[EC2]].\n\n- [[Tuần 2]]\n"
	text, err := yjs.New().PlainText(mustUpdate(t, src), Fragment)
	if err != nil {
		t.Fatal(err)
	}
	md := read(t, mustUpdate(t, src))
	if again := read(t, mustUpdate(t, md)); again != md {
		t.Errorf("not stable:\n%s\n---\n%s", md, again)
	}
	for _, want := range []string{"[[Từ điển AWS | 1. Compute]]", "[[EC2]]", "[[Tuần 2]]"} {
		if !strings.Contains(text, want) {
			t.Errorf("the note's text lacks %q:\n%s", want, text)
		}
		if !strings.Contains(md, want) {
			t.Errorf("the Markdown read back lacks %q:\n%s", want, md)
		}
	}
}

// A link whose title has a | inside a table cell must not split the cell.
func TestNoteLinkInATableCell(t *testing.T) {
	// in a table a | in the text is written \| (GFM), and the cell's text gets a plain |
	src := "| Nhóm | Note |\n| --- | --- |\n| Compute | [[Từ điển AWS \\| 1. Compute]] |\n"
	md := read(t, mustUpdate(t, src))
	if again := read(t, mustUpdate(t, md)); again != md {
		t.Errorf("not stable:\n%s\n---\n%s", md, again)
	}
	text, err := yjs.New().PlainText(mustUpdate(t, md), Fragment)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(text, "[[Từ điển AWS | 1. Compute]]") {
		t.Errorf("the cell lost its link:\n%s\n---\n%s", md, text)
	}
}

func TestTogglesWithSummaryOnTheSameLine(t *testing.T) {
	md := "<details><summary>1. Một policy allow s3:* nhưng SCP deny s3:DeleteBucket?</summary>\n\nKhông. SCP thắng.\n\n</details>\n" +
		"<details open><summary>2. Cấp quyền tạm thời?</summary>\n\nDùng IAM role.\n\n</details>\n" +
		"```\n<details><summary>code</summary>\n```\n"
	blocks := parse(md, 0)
	var names []string
	for _, b := range blocks {
		names = append(names, b.name)
	}
	if strings.Join(names, ",") != "details,details,codeBlock" {
		t.Fatalf("blocks: %v", names)
	}
}
