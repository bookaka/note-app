// Package mdnote turns Markdown into a note body and a note body into Markdown. A body is a Yjs
// document whose fragment "content" holds the blocks the editor knows (headings, paragraphs, lists,
// checklists, quotes, code, tables, callouts, toggles). The editor (TipTap on y-prosemirror) reads
// block attributes with their types, such as checked (boolean) and level (number), so they are
// written with those types and not as text.
package mdnote

// Fragment is the name of the Yjs fragment that holds a note body (packages/shared DOC_FRAGMENT_NAME).
const Fragment = "content"

// node is one block of the body, the shape the editor stores: a name, typed attributes, and either
// child blocks or inline content (runs, hard breaks and images).
type node struct {
	name   string
	attrs  map[string]any
	blocks []*node
	inline []inline // only for blocks that hold text: paragraph, heading, codeBlock, detailsSummary
}

// inline is a run of text with marks, a hard break, or an image.
type inline struct {
	text  string
	marks map[string]any // mark name -> mark attributes; nil for plain text
	node  *node          // a hardBreak or image element; then text is empty
}

func (n *node) addBlock(c *node) *node {
	n.blocks = append(n.blocks, c)
	return c
}

func para(runs []inline) *node { return &node{name: "paragraph", inline: runs} }
