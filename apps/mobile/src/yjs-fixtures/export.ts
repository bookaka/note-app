// Exports Yjs fixtures made with the real editor schema (P3a-api T1). The Go server tests use them
// to check a Go Yjs port against JS Yjs. Run: node_modules/.bin/tsx apps/mobile/src/yjs-fixtures/export.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getSchema, type JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYDoc, yDocToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { bytesToBase64, DOC_FRAGMENT_NAME } from "@note/shared";
import { baseExtensions } from "../../editor-web/extensions";
import { FIXTURE_DIR } from "./paths";

const schema = getSchema(baseExtensions);
const text = (value: string, marks?: { type: string }[]): JSONContent =>
  marks ? { type: "text", text: value, marks } : { type: "text", text: value };
const paragraph = (value: string): JSONContent => ({
  type: "paragraph",
  content: [text(value)],
});

interface Fixture {
  name: string;
  description: string;
  updates: string[];
  expected: { text: string; prosemirror: JSONContent };
}

function describeDoc(doc: Y.Doc) {
  const prosemirror = yDocToProsemirrorJSON(doc, DOC_FRAGMENT_NAME) as JSONContent;
  return { text: schema.nodeFromJSON(prosemirror).textContent, prosemirror };
}

function write(fixture: Fixture) {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  writeFileSync(join(FIXTURE_DIR, `${fixture.name}.json`), JSON.stringify(fixture) + "\n");
  console.log(
    `${fixture.name}: ${fixture.updates.length} update(s), ${fixture.expected.text.length} chars`,
  );
}

/** Run an edit on a copy of `base` and return the single update it produced. */
function edit(base: Y.Doc, change: (fragment: Y.XmlFragment) => void): Uint8Array {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(base));
  let captured: Uint8Array | null = null;
  copy.on("update", (update: Uint8Array) => {
    captured = captured ? Y.mergeUpdates([captured, update]) : update;
  });
  change(copy.getXmlFragment(DOC_FRAGMENT_NAME));
  if (!captured) throw new Error("the edit produced no update");
  return captured;
}

const paragraphText = (fragment: Y.XmlFragment, index: number): Y.XmlText => {
  const node = fragment.get(index) as Y.XmlElement;
  return node.get(0) as Y.XmlText;
};

// 1. A formatted note: headings, bold, italic, lists, checkboxes, an image, Vietnamese text.
const sample: JSONContent = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [text("Tiếng Việt: tiêu đề")] },
    {
      type: "paragraph",
      content: [
        text("Bình thường, "),
        text("đậm", [{ type: "bold" }]),
        text(", "),
        text("nghiêng", [{ type: "italic" }]),
        text(" và "),
        text("cả hai", [{ type: "bold" }, { type: "italic" }]),
      ],
    },
    {
      type: "bulletList",
      content: [
        { type: "listItem", content: [paragraph("một")] },
        { type: "listItem", content: [paragraph("hai")] },
      ],
    },
    {
      type: "orderedList",
      attrs: { start: 1 },
      content: [{ type: "listItem", content: [paragraph("đầu tiên")] }],
    },
    {
      type: "taskList",
      content: [
        { type: "taskItem", attrs: { checked: true }, content: [paragraph("xong")] },
        { type: "taskItem", attrs: { checked: false }, content: [paragraph("chưa xong")] },
      ],
    },
    { type: "image", attrs: { src: "file:///note/photo.png", alt: "ảnh" } },
  ],
};
{
  const doc = prosemirrorJSONToYDoc(schema, sample, DOC_FRAGMENT_NAME);
  write({
    name: "formatted-sample",
    description:
      "Headings, bold, italic, lists, checkboxes, an image and Vietnamese text in one update.",
    updates: [bytesToBase64(Y.encodeStateAsUpdate(doc))],
    expected: describeDoc(doc),
  });
}

// 2. Two clients edit the same paragraph at the same time (and one deletes text elsewhere).
{
  const baseDoc = prosemirrorJSONToYDoc(
    schema,
    {
      type: "doc",
      content: [paragraph("Dòng một"), paragraph("Dòng hai có nhiều chữ"), paragraph("Dòng ba")],
    },
    DOC_FRAGMENT_NAME,
  );
  const base = Y.encodeStateAsUpdate(baseDoc);
  const a = edit(baseDoc, (fragment) => paragraphText(fragment, 0).insert(0, "[A] "));
  const b = edit(baseDoc, (fragment) => {
    const first = paragraphText(fragment, 0);
    first.insert(first.length, " [B]");
    const second = paragraphText(fragment, 1);
    second.delete(7, 5); // removes "i có " (5 characters from index 7)
  });
  const merged = new Y.Doc();
  for (const update of [base, a, b]) Y.applyUpdate(merged, update);
  write({
    name: "concurrent-same-paragraph",
    description: "Base note, then client A and client B edits made from the base at the same time.",
    updates: [base, a, b].map(bytesToBase64),
    expected: describeDoc(merged),
  });
}

// 3. Deletes: a list item and an image are removed after the first update.
{
  const doc = prosemirrorJSONToYDoc(schema, sample, DOC_FRAGMENT_NAME);
  const first = Y.encodeStateAsUpdate(doc);
  const deletion = edit(doc, (fragment) => {
    const bullets = fragment.get(2) as Y.XmlElement;
    bullets.delete(0, 1); // first list item
    fragment.delete(5, 1); // the image
    const heading = fragment.get(0) as Y.XmlElement;
    (heading.get(0) as Y.XmlText).delete(0, 8); // "Tiếng Vi"
  });
  const after = new Y.Doc();
  for (const update of [first, deletion]) Y.applyUpdate(after, update);
  write({
    name: "deletes-and-image",
    description:
      "The formatted sample, then an update that deletes a list item, the image and heading text.",
    updates: [first, deletion].map(bytesToBase64),
    expected: describeDoc(after),
  });
}

// 4. A note of about 100,000 characters (1000 paragraphs).
{
  const big: JSONContent = {
    type: "doc",
    content: Array.from({ length: 1000 }, (_, i) => paragraph(`Đoạn ${i}: ` + "chữ ".repeat(24))),
  };
  const doc = prosemirrorJSONToYDoc(schema, big, DOC_FRAGMENT_NAME);
  write({
    name: "large-note",
    description: "About 100,000 characters in 1000 paragraphs, one update.",
    updates: [bytesToBase64(Y.encodeStateAsUpdate(doc))],
    expected: describeDoc(doc),
  });
}

// 5. Concurrent inserts at the SAME position plus a delete that overlaps them.
{
  const baseDoc = prosemirrorJSONToYDoc(
    schema,
    { type: "doc", content: [paragraph("abcdef")] },
    DOC_FRAGMENT_NAME,
  );
  const base = Y.encodeStateAsUpdate(baseDoc);
  const a = edit(baseDoc, (fragment) => paragraphText(fragment, 0).insert(3, "XX"));
  const b = edit(baseDoc, (fragment) => paragraphText(fragment, 0).insert(3, "YY"));
  const c = edit(baseDoc, (fragment) => paragraphText(fragment, 0).delete(2, 3)); // removes "cde"
  const merged = new Y.Doc();
  for (const update of [base, a, b, c]) Y.applyUpdate(merged, update);
  write({
    name: "same-position-and-overlapping-delete",
    description:
      "Three clients edit from one base: two insert at the same index, one deletes a range around it.",
    updates: [base, a, b, c].map(bytesToBase64),
    expected: describeDoc(merged),
  });
}

// 6. A history of many small updates, like real typing (300 updates).
{
  const doc = prosemirrorJSONToYDoc(
    schema,
    { type: "doc", content: [paragraph("Gõ: ")] },
    DOC_FRAGMENT_NAME,
  );
  const updates: Uint8Array[] = [Y.encodeStateAsUpdate(doc)];
  doc.on("update", (update: Uint8Array) => updates.push(update));
  const fragment = doc.getXmlFragment(DOC_FRAGMENT_NAME);
  const typed = "Gõ từng chữ một, rồi xóa vài chữ.";
  for (let i = 0; i < 300; i++) {
    const target = paragraphText(fragment, 0);
    if (i % 10 === 9 && target.length > 0) target.delete(target.length - 1, 1);
    else target.insert(target.length, typed[i % typed.length] ?? "x");
  }
  write({
    name: "typing-history",
    description: "300 small updates from one client: typing with occasional backspaces.",
    updates: updates.map(bytesToBase64),
    expected: describeDoc(doc),
  });
}

// 7. Characters outside the Basic Multilingual Plane (emoji count as two UTF-16 units in Yjs).
{
  const baseDoc = prosemirrorJSONToYDoc(
    schema,
    { type: "doc", content: [paragraph("a😀b😀c Việt")] },
    DOC_FRAGMENT_NAME,
  );
  const base = Y.encodeStateAsUpdate(baseDoc);
  const a = edit(baseDoc, (fragment) => paragraphText(fragment, 0).delete(3, 1)); // removes "b"
  const b = edit(baseDoc, (fragment) => paragraphText(fragment, 0).insert(5, "🎉")); // after the 2nd emoji
  const merged = new Y.Doc();
  for (const update of [base, a, b]) Y.applyUpdate(merged, update);
  write({
    name: "emoji-offsets",
    description:
      "Emoji (two UTF-16 units each) with a delete and an insert made concurrently around them.",
    updates: [base, a, b].map(bytesToBase64),
    expected: describeDoc(merged),
  });
}
