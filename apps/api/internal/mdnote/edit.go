package mdnote

import (
	"errors"
	"fmt"
	"strings"

	ygo "github.com/Deln0r/ygo"
)

// ErrSectionNotFound means no heading of a note has the given text.
var ErrSectionNotFound = errors.New("mdnote: section not found")

// edit applies fn to the document built from parts and returns the update that holds only what fn
// changed. The caller stores that update on the note like any client's edit, so it merges with whatever
// other devices changed meanwhile and the note's history keeps a version.
func edit(parts [][]byte, fn func(txn *ygo.TransactionMut, frag *ygo.XmlFragment) error) (update []byte, err error) {
	defer func() {
		if r := recover(); r != nil {
			update, err = nil, fmt.Errorf("mdnote: could not edit the note")
		}
	}()
	d, err := open(parts)
	if err != nil {
		return nil, err
	}
	before := ygo.EncodeStateVector(d)
	txn := d.WriteTxn()
	frag := ygo.XmlFragmentIn(txn, Fragment)
	if err := fn(txn, frag); err != nil {
		txn.Commit()
		return nil, err
	}
	txn.Commit()
	return ygo.EncodeDiff(d, before)
}

func insertBlocks(txn *ygo.TransactionMut, frag *ygo.XmlFragment, at uint64, blocks []*node) {
	for i, b := range blocks {
		writeBlock(txn, func(name string) *ygo.XmlElement {
			return frag.InsertXmlElement(txn, at+uint64(i), name)
		}, b)
	}
}

// AppendMarkdown returns the update that adds the Markdown at the end of the note.
func AppendMarkdown(parts [][]byte, markdown string) ([]byte, error) {
	if len(markdown) > MaxMarkdownBytes {
		return nil, ErrTooLarge
	}
	blocks := parse(markdown, 0)
	return edit(parts, func(txn *ygo.TransactionMut, frag *ygo.XmlFragment) error {
		insertBlocks(txn, frag, frag.Length(), blocks)
		return nil
	})
}

func headingLevel(el *ygo.XmlElement) int {
	if el.NodeName() != "heading" {
		return 0
	}
	l := attrInt(el, "level", 1)
	if l < 1 {
		return 1
	}
	return l
}

func sameHeading(a, b string) bool {
	norm := func(s string) string {
		return strings.ToLower(strings.Join(strings.Fields(strings.TrimLeft(strings.TrimSpace(s), "# ")), " "))
	}
	return norm(a) == norm(b)
}

// ReplaceSection returns the update that replaces what is under a heading (up to the next heading
// of the same or a higher level) with the Markdown. The heading itself stays. The first heading with
// that text, ignoring case and spacing, is used.
func ReplaceSection(parts [][]byte, heading, markdown string) ([]byte, error) {
	if len(markdown) > MaxMarkdownBytes {
		return nil, ErrTooLarge
	}
	blocks := parse(markdown, 0)
	return edit(parts, func(txn *ygo.TransactionMut, frag *ygo.XmlFragment) error {
		var top []*ygo.XmlElement
		frag.Range(func(_ uint64, c any) bool {
			if e, ok := c.(*ygo.XmlElement); ok {
				top = append(top, e)
			} else {
				top = append(top, nil)
			}
			return true
		})
		start, level := -1, 0
		for i, e := range top {
			if e != nil && headingLevel(e) > 0 && sameHeading(plainText(e), heading) {
				start, level = i, headingLevel(e)
				break
			}
		}
		if start < 0 {
			return ErrSectionNotFound
		}
		end := len(top)
		for i := start + 1; i < len(top); i++ {
			if l := headingLevel(top[i]); top[i] != nil && l > 0 && l <= level {
				end = i
				break
			}
		}
		if end > start+1 {
			frag.Delete(txn, uint64(start+1), uint64(end-start-1))
		}
		insertBlocks(txn, frag, uint64(start+1), blocks)
		return nil
	})
}

// Headings lists the headings of a note in order, to help an agent pick a section.
func Headings(parts [][]byte) (out []string, err error) {
	defer func() {
		if r := recover(); r != nil {
			out, err = nil, ErrInvalidState
		}
	}()
	d, err := open(parts)
	if err != nil {
		return nil, err
	}
	txn := d.WriteTxn()
	defer txn.Commit()
	ygo.XmlFragmentIn(txn, Fragment).Range(func(_ uint64, c any) bool {
		if e, ok := c.(*ygo.XmlElement); ok && headingLevel(e) > 0 {
			out = append(out, strings.Repeat("#", headingLevel(e))+" "+plainText(e))
		}
		return true
	})
	return out, nil
}
