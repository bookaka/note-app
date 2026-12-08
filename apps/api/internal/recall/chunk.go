// Package recall lets a person ask their own notes in plain words. Each live note is cut into
// passages; a passage gets a vector from an embedding service that runs next to the API (the text
// never goes to a third party) and a search vector for words. A question finds the best passages
// (by meaning and by words, only in notes the person can read) and shows them with the note they
// came from.
package recall

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// Chunking limits, in characters (not bytes: Vietnamese text has multi-byte letters).
const (
	// TargetChars is the size a passage grows to before a new one starts. About 150 to 250 words:
	// the model reads at most 512 tokens, and a Vietnamese word is more than one token.
	TargetChars = 900
	// MaxChars is the most one passage may hold (a block that is bigger is cut).
	MaxChars = 1200
	// OverlapChars is how much of the end of a cut block starts the next piece, so a sentence that
	// falls on the cut is whole in one of them.
	OverlapChars = 120
	// MaxChunksPerNote bounds the work for one note.
	MaxChunksPerNote = 200
)

// Chunk is one passage of a note.
type Chunk struct {
	Seq     int
	Heading string // the nearest heading above it, without the # marks
	Content string
}

// Split cuts a note (its title and its body as Markdown) into passages. Blocks (paragraphs, list
// items, tables) stay whole when they fit; a heading starts a new passage; a note with no body
// gives one passage holding the title, so a note that is only a title can still be found.
func Split(title, markdown string) []Chunk {
	title = strings.TrimSpace(title)
	var out []Chunk
	heading := ""
	var cur strings.Builder
	curHeading := ""
	flush := func() {
		text := strings.TrimSpace(cur.String())
		cur.Reset()
		if text == "" {
			return
		}
		for _, piece := range cut(text) {
			if len(out) >= MaxChunksPerNote {
				return
			}
			out = append(out, Chunk{Seq: len(out), Heading: curHeading, Content: piece})
		}
	}
	for _, block := range blocks(markdown) {
		if h, ok := headingOf(block); ok {
			flush()
			heading = h
			curHeading = h
			continue
		}
		if cur.Len() == 0 {
			curHeading = heading
		}
		if cur.Len() > 0 && utf8.RuneCountInString(cur.String())+utf8.RuneCountInString(block) > TargetChars {
			flush()
			curHeading = heading
		}
		if cur.Len() > 0 {
			cur.WriteString("\n\n")
		}
		cur.WriteString(block)
	}
	flush()
	if len(out) == 0 && title != "" {
		out = append(out, Chunk{Seq: 0, Content: cutRunes(title, MaxChars)})
	}
	return out
}

// blocks splits Markdown into blocks at blank lines, keeping the inside of a code fence together.
func blocks(md string) []string {
	var out []string
	var cur []string
	fenced := false
	flush := func() {
		if len(cur) > 0 {
			if s := strings.TrimSpace(strings.Join(cur, "\n")); s != "" {
				out = append(out, s)
			}
			cur = cur[:0]
		}
	}
	for _, line := range strings.Split(strings.ReplaceAll(md, "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") {
			fenced = !fenced
		}
		if !fenced && trimmed == "" {
			flush()
			continue
		}
		// a heading is its own block, even without a blank line around it
		if !fenced && strings.HasPrefix(trimmed, "#") && isHeading(trimmed) {
			flush()
			out = append(out, trimmed)
			continue
		}
		cur = append(cur, line)
	}
	flush()
	return out
}

func isHeading(line string) bool {
	n := 0
	for n < len(line) && line[n] == '#' {
		n++
	}
	return n >= 1 && n <= 6 && len(line) > n && line[n] == ' '
}

func headingOf(block string) (string, bool) {
	if strings.Contains(block, "\n") || !isHeading(block) {
		return "", false
	}
	return strings.TrimSpace(strings.TrimLeft(block, "#")), true
}

// cut returns text whole when it fits, and otherwise pieces of at most MaxChars that end at a line
// or sentence break where there is one, each starting with the tail of the one before.
func cut(text string) []string {
	r := []rune(text)
	if len(r) <= MaxChars {
		return []string{text}
	}
	var out []string
	for start := 0; start < len(r); {
		end := min(start+TargetChars, len(r))
		if end < len(r) {
			end = breakNear(r, start, end)
		}
		piece := strings.TrimSpace(string(r[start:end]))
		if piece != "" {
			out = append(out, piece)
		}
		if end >= len(r) {
			break
		}
		start = max(end-OverlapChars, start+1)
	}
	return out
}

// breakNear moves end back to a line break, a sentence end or a space in the last quarter of the
// piece, so words are not cut in half. It keeps end when there is none.
func breakNear(r []rune, start, end int) int {
	floor := end - (end-start)/4
	for i := end; i > floor; i-- {
		if r[i-1] == '\n' {
			return i
		}
	}
	for i := end; i > floor; i-- {
		if (r[i-1] == '.' || r[i-1] == '!' || r[i-1] == '?') && i < len(r) && unicode.IsSpace(r[i]) {
			return i
		}
	}
	for i := end; i > floor; i-- {
		if unicode.IsSpace(r[i-1]) {
			return i
		}
	}
	return end
}

func cutRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

// PassageText is what is given to the embedding model for a passage: the note's title and the
// heading come first, so a short passage still says what it is about.
func PassageText(title string, c Chunk) string {
	var b strings.Builder
	if t := strings.TrimSpace(title); t != "" {
		b.WriteString(t)
	}
	if c.Heading != "" && c.Heading != strings.TrimSpace(title) {
		if b.Len() > 0 {
			b.WriteString(" - ")
		}
		b.WriteString(c.Heading)
	}
	if b.Len() > 0 {
		b.WriteString("\n")
	}
	b.WriteString(c.Content)
	return b.String()
}
