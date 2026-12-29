package mdnote

import (
	"fmt"
	"regexp"
	"strings"

	ygo "github.com/Deln0r/ygo"
)

// ErrInvalidState means the stored parts do not form a document.
var ErrInvalidState = fmt.Errorf("mdnote: invalid note state")

// open builds a document from stored parts (snapshot first, then updates).
func open(parts [][]byte) (d *ygo.Doc, err error) {
	defer func() {
		if r := recover(); r != nil {
			d, err = nil, ErrInvalidState
		}
	}()
	d = ygo.NewDoc()
	for _, p := range parts {
		if err := ygo.ApplyUpdate(d, p); err != nil {
			return nil, ErrInvalidState
		}
	}
	return d, nil
}

// ToMarkdown reads a note body (its stored parts) as Markdown: headings, lists, checklists, quotes,
// code, tables, callouts and toggles keep their form, so an agent can read a note and write it back.
func ToMarkdown(parts [][]byte) (md string, err error) {
	defer func() {
		if r := recover(); r != nil {
			md, err = "", ErrInvalidState
		}
	}()
	d, err := open(parts)
	if err != nil {
		return "", err
	}
	txn := d.WriteTxn()
	defer txn.Commit()
	frag := ygo.XmlFragmentIn(txn, Fragment)
	var blocks []string
	frag.Range(func(_ uint64, child any) bool {
		if el, ok := child.(*ygo.XmlElement); ok {
			if s := renderBlock(el, 0); s != "" {
				blocks = append(blocks, s)
			}
		}
		return true
	})
	return strings.Join(blocks, "\n\n") + "\n", nil
}

func attrInt(el *ygo.XmlElement, name string, def int) int {
	switch v := anyAttr(el, name).(type) {
	case float64:
		return int(v)
	case int:
		return v
	case int64:
		return int(v)
	case string:
		var n int
		if _, err := fmt.Sscanf(v, "%d", &n); err == nil {
			return n
		}
	}
	return def
}

func attrBool(el *ygo.XmlElement, name string) bool {
	switch v := anyAttr(el, name).(type) {
	case bool:
		return v
	case string:
		return v == "true"
	}
	return false
}

func attrString(el *ygo.XmlElement, name string) string {
	if v, ok := anyAttr(el, name).(string); ok {
		return v
	}
	return ""
}

func anyAttr(el *ygo.XmlElement, name string) any {
	v, _ := el.GetAttributeAny(name)
	return v
}

func kids(el *ygo.XmlElement) (out []any) {
	el.Range(func(_ uint64, c any) bool {
		out = append(out, c)
		return true
	})
	return out
}

func elems(el *ygo.XmlElement) (out []*ygo.XmlElement) {
	for _, c := range kids(el) {
		if e, ok := c.(*ygo.XmlElement); ok {
			out = append(out, e)
		}
	}
	return out
}

// renderBlock writes one block as Markdown. depth is how far lists nest (it only sets indentation).
func renderBlock(el *ygo.XmlElement, depth int) string {
	switch el.NodeName() {
	case "heading":
		level := attrInt(el, "level", 1)
		if level < 1 {
			level = 1
		}
		if level > 6 {
			level = 6
		}
		return strings.Repeat("#", level) + " " + renderInline(el)
	case "paragraph":
		return renderInline(el)
	case "codeBlock":
		code := plainText(el)
		fence := "```"
		for strings.Contains(code, fence) {
			fence += "`"
		}
		return fence + attrString(el, "language") + "\n" + code + "\n" + fence
	case "horizontalRule":
		return "---"
	case "image":
		return "![" + escapeText(attrString(el, "alt")) + "](" + attrString(el, "src") + ")"
	case "blockquote":
		return quote(joinBlocks(el, depth))
	case "callout":
		kind := strings.ToUpper(attrString(el, "kind"))
		if kind == "" {
			kind = "NOTE"
		}
		body := joinBlocks(el, depth)
		if body == "" {
			return "> [!" + kind + "]"
		}
		return "> [!" + kind + "]\n" + quote(body)
	case "details":
		parts := elems(el)
		title, body := "", ""
		for _, p := range parts {
			switch p.NodeName() {
			case "detailsSummary":
				title = renderInline(p)
			case "detailsContent":
				body = joinBlocks(p, depth)
			}
		}
		out := "<details>\n<summary>" + title + "</summary>\n"
		if body != "" {
			out += "\n" + body + "\n"
		}
		return out + "\n</details>"
	case "bulletList", "orderedList", "taskList":
		return renderList(el, depth)
	case "table":
		return renderTable(el)
	}
	// An unknown block: keep its text so nothing is silently dropped.
	if body := joinBlocks(el, depth); body != "" {
		return body
	}
	return renderInline(el)
}

func joinBlocks(el *ygo.XmlElement, depth int) string {
	var out []string
	for _, c := range elems(el) {
		if s := renderBlock(c, depth); s != "" {
			out = append(out, s)
		}
	}
	return strings.Join(out, "\n\n")
}

func quote(s string) string {
	lines := strings.Split(s, "\n")
	for i, l := range lines {
		if l == "" {
			lines[i] = ">"
		} else {
			lines[i] = "> " + l
		}
	}
	return strings.Join(lines, "\n")
}

func renderList(list *ygo.XmlElement, depth int) string {
	var out []string
	n := attrInt(list, "start", 1)
	for _, item := range elems(list) {
		marker := "- "
		switch list.NodeName() {
		case "orderedList":
			marker = fmt.Sprintf("%d. ", n)
			n++
		case "taskList":
			marker = "- [ ] "
			if attrBool(item, "checked") {
				marker = "- [x] "
			}
		}
		pad := strings.Repeat(" ", len(marker))
		var first string
		var rest []string
		for i, b := range elems(item) {
			s := renderBlock(b, depth+1)
			switch {
			case i == 0:
				first = s
			case s != "":
				rest = append(rest, s)
			}
		}
		text := marker + indentContinuation(first, pad)
		for _, r := range rest {
			text += "\n" + indentAll(r, pad)
		}
		out = append(out, text)
	}
	return strings.Join(out, "\n")
}

func indentContinuation(s, pad string) string {
	return strings.ReplaceAll(s, "\n", "\n"+pad)
}

func indentAll(s, pad string) string {
	lines := strings.Split(s, "\n")
	for i, l := range lines {
		if l != "" {
			lines[i] = pad + l
		}
	}
	return strings.Join(lines, "\n")
}

func renderTable(t *ygo.XmlElement) string {
	var rows [][]string
	for _, row := range elems(t) {
		var cells []string
		for _, cell := range elems(row) {
			text := strings.ReplaceAll(joinBlocks(cell, 0), "\n", " ")
			cells = append(cells, strings.ReplaceAll(text, "|", `\|`))
		}
		rows = append(rows, cells)
	}
	if len(rows) == 0 {
		return ""
	}
	width := 0
	for _, r := range rows {
		if len(r) > width {
			width = len(r)
		}
	}
	line := func(r []string) string {
		cells := make([]string, width)
		copy(cells, r)
		return "| " + strings.Join(cells, " | ") + " |"
	}
	sep := make([]string, width)
	for i := range sep {
		sep[i] = "---"
	}
	out := []string{line(rows[0]), "| " + strings.Join(sep, " | ") + " |"}
	for _, r := range rows[1:] {
		out = append(out, line(r))
	}
	return strings.Join(out, "\n")
}

// plainText is the text of a block without marks (code blocks, headings used as names).
func plainText(el *ygo.XmlElement) string {
	var b strings.Builder
	for _, c := range kids(el) {
		switch v := c.(type) {
		case *ygo.XmlText:
			for _, op := range v.ToDelta() {
				b.WriteString(op.Insert)
			}
		case *ygo.XmlElement:
			if v.NodeName() == "hardBreak" {
				b.WriteString("\n")
			}
		}
	}
	return b.String()
}

// renderInline writes the text children of a block with their marks.
func renderInline(el *ygo.XmlElement) string {
	var b strings.Builder
	for _, c := range kids(el) {
		switch v := c.(type) {
		case *ygo.XmlText:
			for _, op := range v.ToDelta() {
				b.WriteString(markRun(op.Insert, op.Attributes))
			}
		case *ygo.XmlElement:
			switch v.NodeName() {
			case "hardBreak":
				b.WriteString("  \n")
			case "image":
				b.WriteString("![" + escapeText(attrString(v, "alt")) + "](" + attrString(v, "src") + ")")
			}
		}
	}
	return b.String()
}

func markRun(text string, marks ygo.Attrs) string {
	if text == "" {
		return ""
	}
	if _, ok := marks["code"]; ok && marks["code"] != nil {
		fence := "`"
		for strings.Contains(text, fence) {
			fence += "`"
		}
		return fence + text + fence
	}
	// keep spaces outside the markers: "** a **" is not bold in Markdown
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return text
	}
	lead := text[:len(text)-len(strings.TrimLeft(text, " \t"))]
	trail := text[len(strings.TrimRight(text, " \t")):]
	s := escapeText(trimmed)
	if has(marks, "bold") {
		s = "**" + s + "**"
	}
	if has(marks, "italic") {
		s = "*" + s + "*"
	}
	if has(marks, "strike") {
		s = "~~" + s + "~~"
	}
	if link, ok := marks["link"].(map[string]any); ok {
		if href, _ := link["href"].(string); href != "" && !strings.HasPrefix(href, "att:") {
			s = "[" + s + "](" + href + ")"
		}
	}
	return lead + s + trail
}

func has(marks ygo.Attrs, name string) bool {
	v, ok := marks[name]
	return ok && v != nil
}

// noteLink is a link to another note as the app writes it: [[Title]] (the note is found by title).
var noteLink = regexp.MustCompile(`\[\[[^\[\]\n]{1,200}\]\]`)

// escapeText protects characters that would turn plain text into Markdown syntax. The brackets of a
// [[note link]] and the title inside stay as they are, so an agent reads (and copies) the link as the
// app writes it. Brackets alone are not a Markdown link, so this reads back the same.
func escapeText(s string) string {
	links := noteLink.FindAllStringIndex(s, -1)
	if len(links) == 0 {
		return escapePlain(s)
	}
	var b strings.Builder
	last := 0
	for _, m := range links {
		b.WriteString(escapePlain(s[last:m[0]]))
		b.WriteString(s[m[0]:m[1]]) // the parser keeps what is between [[ and ]] as it is
		last = m[1]
	}
	b.WriteString(escapePlain(s[last:]))
	return b.String()
}

func escapePlain(s string) string {
	var b strings.Builder
	for i, r := range s {
		switch r {
		case '\\', '*', '_', '`', '[', ']', '<', '>', '~', '|':
			b.WriteByte('\\')
		case '#', '-', '+':
			if i == 0 {
				b.WriteByte('\\')
			}
		}
		b.WriteRune(r)
	}
	return b.String()
}
