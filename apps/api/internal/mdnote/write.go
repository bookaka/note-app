package mdnote

import (
	"errors"
	"fmt"

	ygo "github.com/Deln0r/ygo"
)

// ErrTooLarge means the Markdown is over MaxMarkdownBytes.
var ErrTooLarge = errors.New("mdnote: markdown too large")

// MaxMarkdownBytes bounds one conversion (the server also limits request bodies).
const MaxMarkdownBytes = 1 << 20

// ToUpdate writes Markdown as a fresh note body and returns it as a Yjs update (version 1) that a
// client applies to an empty document. Use Append to add to a note that already has content.
func ToUpdate(markdown string) (update []byte, err error) {
	if len(markdown) > MaxMarkdownBytes {
		return nil, ErrTooLarge
	}
	defer func() {
		if r := recover(); r != nil {
			update, err = nil, fmt.Errorf("mdnote: could not write the note")
		}
	}()
	d := ygo.NewDoc()
	txn := d.WriteTxn()
	frag := ygo.XmlFragmentIn(txn, Fragment)
	for i, b := range parse(markdown, 0) {
		writeBlock(txn, func(name string) *ygo.XmlElement { return frag.InsertXmlElement(txn, uint64(i), name) }, b)
	}
	txn.Commit()
	return ygo.EncodeStateAsUpdate(d), nil
}

func writeBlock(txn *ygo.TransactionMut, make func(name string) *ygo.XmlElement, b *node) {
	el := make(b.name)
	for k, v := range b.attrs {
		el.SetAttributeAny(txn, k, v)
	}
	if len(b.blocks) > 0 {
		for i, c := range b.blocks {
			i := i
			writeBlock(txn, func(name string) *ygo.XmlElement { return el.InsertXmlElement(txn, uint64(i), name) }, c)
		}
		return
	}
	writeInline(txn, el, b.inline)
}

// writeInline puts runs into text children of el; a hard break or image splits the text.
func writeInline(txn *ygo.TransactionMut, el *ygo.XmlElement, items []inline) {
	idx := uint64(0)
	var cur *ygo.XmlText
	active := map[string]bool{}
	pos := uint64(0)
	for _, it := range items {
		if it.node != nil {
			child := el.InsertXmlElement(txn, idx, it.node.name)
			idx++
			for k, v := range it.node.attrs {
				child.SetAttributeAny(txn, k, v)
			}
			cur = nil
			continue
		}
		if it.text == "" {
			continue
		}
		if cur == nil {
			cur = el.InsertXmlText(txn, idx)
			idx++
			pos = 0
			active = map[string]bool{}
		}
		// Text typed after a marked run inherits its marks unless they are cleared (nil), so each
		// run states every mark that was active before and is not wanted now.
		attrs := ygo.Attrs{}
		for k, v := range it.marks {
			attrs[k] = v
		}
		for k := range active {
			if _, keep := it.marks[k]; !keep {
				attrs[k] = nil
			}
		}
		active = map[string]bool{}
		for k := range it.marks {
			active[k] = true
		}
		if len(attrs) == 0 {
			_ = cur.Insert(txn, pos, it.text)
		} else {
			_ = cur.InsertWithAttributes(txn, pos, it.text, attrs)
		}
		pos += utf16Len(it.text)
	}
}

func utf16Len(s string) uint64 {
	n := uint64(0)
	for _, r := range s {
		if r >= 0x10000 {
			n += 2
		} else {
			n++
		}
	}
	return n
}
