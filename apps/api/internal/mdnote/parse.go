package mdnote

import (
	"bytes"
	"regexp"
	"strings"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	extast "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/text"
)

// MaxDepth bounds how deep blocks nest (quotes in lists in toggles…), so a hostile document cannot
// exhaust the stack.
const MaxDepth = 32

var md = goldmark.New(goldmark.WithExtensions(extension.Table, extension.Strikethrough, extension.TaskList))

// parse reads Markdown into blocks.
func parse(src string, depth int) []*node {
	if depth > MaxDepth {
		return []*node{para([]inline{{text: src}})}
	}
	var out []*node
	for _, seg := range splitToggles(src) {
		if seg.toggle {
			summary := &node{name: "detailsSummary", inline: inlineOf(seg.title, depth+1)}
			body := &node{name: "detailsContent", blocks: parse(seg.body, depth+1)}
			if len(body.blocks) == 0 {
				body.blocks = []*node{para(nil)}
			}
			out = append(out, &node{name: "details", blocks: []*node{summary, body}})
			continue
		}
		b := []byte(seg.body)
		doc := md.Parser().Parse(text.NewReader(b))
		for c := doc.FirstChild(); c != nil; c = c.NextSibling() {
			out = append(out, block(c, b, depth)...)
		}
	}
	return out
}

// inlineOf parses a short Markdown line (a toggle title) into runs.
func inlineOf(s string, depth int) []inline {
	b := []byte(s)
	doc := md.Parser().Parse(text.NewReader(b))
	if c := doc.FirstChild(); c != nil {
		return runs(c, b, nil)
	}
	return nil
}

type segment struct {
	toggle bool
	title  string
	body   string
}

var (
	fence       = regexp.MustCompile("^ {0,3}(```|~~~)")
	detailsOpen = regexp.MustCompile(`(?i)^<details( open)?>[ \t]*$`)
	// "<details><summary>Title</summary>" on one line, as chat assistants often write it
	detailsWithSummary = regexp.MustCompile(`(?i)^(<details(?: open)?>)[ \t]*(<summary>.*</summary>)[ \t]*$`)
	summaryLine        = regexp.MustCompile(`(?i)^<summary>(.*?)</summary>[ \t]*$`)
	detailsEnd         = regexp.MustCompile(`(?i)^</details>[ \t]*$`)
)

// splitToggles cuts out top-level <details><summary>Title</summary> … </details> blocks (outside
// code fences) so their content is read as blocks of its own; the rest stays Markdown.
func splitToggles(src string) []segment {
	var lines []string
	inFence := false
	for _, ln := range strings.Split(strings.ReplaceAll(src, "\r\n", "\n"), "\n") {
		if fence.MatchString(ln) {
			inFence = !inFence
		}
		if m := detailsWithSummary.FindStringSubmatch(ln); m != nil && !inFence {
			lines = append(lines, m[1], m[2])
			continue
		}
		lines = append(lines, ln)
	}
	var out []segment
	var rest []string
	flush := func() {
		if len(rest) > 0 {
			out = append(out, segment{body: strings.Join(rest, "\n")})
			rest = nil
		}
	}
	inFence = false
	for i := 0; i < len(lines); i++ {
		ln := lines[i]
		if fence.MatchString(ln) {
			inFence = !inFence
		}
		if !inFence && detailsOpen.MatchString(ln) && i+1 < len(lines) && summaryLine.MatchString(lines[i+1]) {
			title := summaryLine.FindStringSubmatch(lines[i+1])[1]
			depth, j := 1, i+2
			var body []string
			for ; j < len(lines); j++ {
				if detailsOpen.MatchString(lines[j]) {
					depth++
				} else if detailsEnd.MatchString(lines[j]) {
					depth--
					if depth == 0 {
						break
					}
				}
				body = append(body, lines[j])
			}
			if depth == 0 {
				flush()
				out = append(out, segment{toggle: true, title: strings.TrimSpace(title), body: strings.Join(body, "\n")})
				i = j
				continue
			}
		}
		rest = append(rest, ln)
	}
	flush()
	return out
}

var alert = regexp.MustCompile(`^\[!(NOTE|TIP|WARNING|CAUTION|IMPORTANT)\]\s*$`)

func block(n ast.Node, src []byte, depth int) []*node {
	switch v := n.(type) {
	case *ast.Heading:
		return []*node{{name: "heading", attrs: map[string]any{"level": float64(v.Level)}, inline: runs(n, src, nil)}}
	case *ast.Paragraph, *ast.TextBlock:
		return splitImages(runs(n, src, nil))
	case *ast.ThematicBreak:
		return []*node{{name: "horizontalRule"}}
	case *ast.FencedCodeBlock:
		var buf bytes.Buffer
		for i := 0; i < v.Lines().Len(); i++ {
			l := v.Lines().At(i)
			buf.Write(l.Value(src))
		}
		attrs := map[string]any{}
		if lang := string(v.Language(src)); lang != "" {
			attrs["language"] = lang
		}
		return []*node{{name: "codeBlock", attrs: attrs, inline: plain(strings.TrimRight(buf.String(), "\n"))}}
	case *ast.CodeBlock:
		var buf bytes.Buffer
		for i := 0; i < v.Lines().Len(); i++ {
			l := v.Lines().At(i)
			buf.Write(l.Value(src))
		}
		return []*node{{name: "codeBlock", attrs: map[string]any{}, inline: plain(strings.TrimRight(buf.String(), "\n"))}}
	case *ast.HTMLBlock:
		var buf bytes.Buffer
		for i := 0; i < v.Lines().Len(); i++ {
			l := v.Lines().At(i)
			buf.Write(l.Value(src))
		}
		return []*node{para(plain(strings.TrimSpace(buf.String())))}
	case *ast.Blockquote:
		kids := children(v, src, depth+1)
		if first := v.FirstChild(); first != nil {
			if p, ok := first.(*ast.Paragraph); ok && p.Lines().Len() > 0 {
				line := p.Lines().At(0)
				if m := alert.FindStringSubmatch(strings.TrimSpace(string(line.Value(src)))); m != nil {
					kind := strings.ToLower(m[1])
					if kind == "important" {
						kind = "note"
					}
					// the first paragraph minus its "[!KIND]" line, then the other blocks
					var after ast.Node
					for c := p.FirstChild(); c != nil; c = c.NextSibling() {
						if t, ok := c.(*ast.Text); ok && (t.SoftLineBreak() || t.HardLineBreak()) {
							after = c.NextSibling()
							break
						}
					}
					var rest []*node
					if after != nil {
						rest = append(rest, para(runsFrom(after, src, nil)))
					}
					for c := p.NextSibling(); c != nil; c = c.NextSibling() {
						rest = append(rest, block(c, src, depth+1)...)
					}
					if len(rest) == 0 {
						rest = []*node{para(nil)}
					}
					return []*node{{name: "callout", attrs: map[string]any{"kind": kind}, blocks: rest}}
				}
			}
		}
		if len(kids) == 0 {
			kids = []*node{para(nil)}
		}
		return []*node{{name: "blockquote", blocks: kids}}
	case *ast.List:
		return list(v, src, depth)
	case *extast.Table:
		return []*node{table(v, src)}
	}
	return nil
}

func children(n ast.Node, src []byte, depth int) []*node {
	if depth > MaxDepth {
		return []*node{para(plain(strings.TrimSpace(string(n.Text(src)))))}
	}
	var out []*node
	for c := n.FirstChild(); c != nil; c = c.NextSibling() {
		out = append(out, block(c, src, depth)...)
	}
	return out
}

// isTask reports whether a list item starts with a "[ ]" or "[x]" box.
func isTask(li ast.Node) (task, checked bool) {
	if first := li.FirstChild(); first != nil {
		if cb, ok := first.FirstChild().(*extast.TaskCheckBox); ok {
			return true, cb.IsChecked
		}
	}
	return false, false
}

// list reads a list into one list per run of the same kind: the editor keeps checklist items and
// ordinary items in lists of their own, so a list that mixes them becomes two or more.
func list(l *ast.List, src []byte, depth int) []*node {
	var out []*node
	var cur *node
	curTask := false
	for li := l.FirstChild(); li != nil; li = li.NextSibling() {
		task, checked := isTask(li)
		if cur == nil || task != curTask {
			curTask = task
			cur = &node{name: "bulletList"}
			switch {
			case task:
				cur.name = "taskList"
			case l.IsOrdered():
				cur.name = "orderedList"
				start := l.Start
				if len(out) > 0 {
					start = 1
				}
				if start == 0 {
					start = 1
				}
				cur.attrs = map[string]any{"start": float64(start)}
			}
			out = append(out, cur)
		}
		item := &node{name: "listItem"}
		if task {
			item.name = "taskItem"
			item.attrs = map[string]any{"checked": checked}
		}
		item.blocks = children(li, src, depth+1)
		if len(item.blocks) == 0 {
			item.blocks = []*node{para(nil)}
		}
		cur.blocks = append(cur.blocks, item)
	}
	return out
}

// splitImages turns inline content into blocks: the editor keeps an image as a block of its own,
// so text before and after an image become paragraphs around it.
func splitImages(items []inline) []*node {
	var out []*node
	var run []inline
	for _, it := range items {
		if it.node != nil && it.node.name == "image" {
			if len(run) > 0 {
				out = append(out, para(run))
				run = nil
			}
			out = append(out, it.node)
			continue
		}
		run = append(run, it)
	}
	if len(run) > 0 || len(out) == 0 {
		out = append(out, para(run))
	}
	return out
}

func table(t *extast.Table, src []byte) *node {
	out := &node{name: "table"}
	for r := t.FirstChild(); r != nil; r = r.NextSibling() {
		row := &node{name: "tableRow"}
		cellName := "tableCell"
		if _, ok := r.(*extast.TableHeader); ok {
			cellName = "tableHeader"
		}
		for c := r.FirstChild(); c != nil; c = c.NextSibling() {
			cell := &node{name: cellName, attrs: map[string]any{"colspan": float64(1), "rowspan": float64(1)}}
			cell.blocks = []*node{para(cellLinks(runs(c, src, nil)))}
			row.blocks = append(row.blocks, cell)
		}
		out.blocks = append(out.blocks, row)
	}
	return out
}

// cellLinks undoes the \| a table cell needs inside a [[note link]]: the parser keeps what is between
// the brackets as it is, so without this the link's title would keep the backslash.
func cellLinks(in []inline) []inline {
	// the parser hands the brackets over as pieces ("[", "[", "title]", "]"): join plain neighbours
	var out []inline
	for _, it := range in {
		if n := len(out); n > 0 && it.node == nil && out[n-1].node == nil && len(it.marks) == 0 && len(out[n-1].marks) == 0 {
			out[n-1].text += it.text
			continue
		}
		out = append(out, it)
	}
	for i := range out {
		if strings.Contains(out[i].text, `\|`) {
			out[i].text = noteLink.ReplaceAllStringFunc(out[i].text, func(m string) string {
				return strings.ReplaceAll(m, `\|`, "|")
			})
		}
	}
	return out
}

func plain(s string) []inline {
	if s == "" {
		return nil
	}
	return []inline{{text: s}}
}

func withMark(marks map[string]any, name string, attrs map[string]any) map[string]any {
	out := make(map[string]any, len(marks)+1)
	for k, v := range marks {
		out[k] = v
	}
	out[name] = attrs
	return out
}

// runs reads the inline content of a block into runs, carrying the marks down.
func runs(n ast.Node, src []byte, marks map[string]any) []inline {
	return runsFrom(n.FirstChild(), src, marks)
}

func runsFrom(first ast.Node, src []byte, marks map[string]any) []inline {
	var out []inline
	for c := first; c != nil; c = c.NextSibling() {
		switch v := c.(type) {
		case *ast.Text:
			s := string(v.Segment.Value(src))
			if v.SoftLineBreak() {
				s += "\n"
			}
			if s != "" {
				out = append(out, inline{text: s, marks: marks})
			}
			if v.HardLineBreak() {
				out = append(out, inline{node: &node{name: "hardBreak"}})
			}
		case *ast.String:
			out = append(out, inline{text: string(v.Value), marks: marks})
		case *ast.CodeSpan:
			out = append(out, inline{text: string(v.Text(src)), marks: withMark(marks, "code", map[string]any{})})
		case *ast.Emphasis:
			name := "italic"
			if v.Level == 2 {
				name = "bold"
			}
			out = append(out, runs(v, src, withMark(marks, name, map[string]any{}))...)
		case *extast.Strikethrough:
			out = append(out, runs(v, src, withMark(marks, "strike", map[string]any{}))...)
		case *ast.Link:
			out = append(out, runs(v, src, withMark(marks, "link", map[string]any{
				"href": string(v.Destination), "target": "_blank", "rel": "noopener noreferrer nofollow",
				"class": nil, "title": nil,
			}))...)
		case *ast.AutoLink:
			u := string(v.URL(src))
			out = append(out, inline{text: string(v.Label(src)), marks: withMark(marks, "link", map[string]any{
				"href": u, "target": "_blank", "rel": "noopener noreferrer nofollow", "class": nil, "title": nil,
			})})
		case *ast.Image:
			out = append(out, inline{node: &node{name: "image", attrs: map[string]any{
				"src": string(v.Destination), "alt": string(v.Text(src)), "title": nil,
			}}})
		case *extast.TaskCheckBox:
			// the checkbox is the item's checked attribute, not text
		default:
			out = append(out, runs(c, src, marks)...)
		}
	}
	return out
}
