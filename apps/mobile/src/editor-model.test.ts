import { getSchema, type JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYDoc, yDocToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { baseExtensions } from "../editor-web/extensions";

const schema = getSchema(baseExtensions);

/** Save a document into a Yjs document, move it through an encoded update, and load it back. */
function roundTrip(json: JSONContent): JSONContent {
  const saved = prosemirrorJSONToYDoc(schema, json, DOC_FRAGMENT_NAME);
  const update = Y.encodeStateAsUpdate(saved);
  const loaded = new Y.Doc();
  Y.applyUpdate(loaded, update);
  return yDocToProsemirrorJSON(loaded, DOC_FRAGMENT_NAME) as JSONContent;
}

/** Remove attributes whose value is null. In this schema null means "not set", the same as missing. */
function withoutNullAttrs<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => withoutNullAttrs(item)) as T;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, withoutNullAttrs(v)]);
    return Object.fromEntries(entries) as T;
  }
  return value;
}

/** What the schema considers the canonical form of the document (fills in default attributes). */
const canonical = (json: JSONContent) =>
  withoutNullAttrs(schema.nodeFromJSON(json).toJSON() as JSONContent);

const text = (value: string, marks?: { type: string }[]): JSONContent =>
  marks ? { type: "text", text: value, marks } : { type: "text", text: value };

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
        { type: "listItem", content: [{ type: "paragraph", content: [text("một")] }] },
        { type: "listItem", content: [{ type: "paragraph", content: [text("hai")] }] },
      ],
    },
    {
      type: "orderedList",
      attrs: { start: 1 },
      content: [
        { type: "listItem", content: [{ type: "paragraph", content: [text("đầu tiên")] }] },
      ],
    },
    {
      type: "taskList",
      content: [
        {
          type: "taskItem",
          attrs: { checked: true },
          content: [{ type: "paragraph", content: [text("xong")] }],
        },
        {
          type: "taskItem",
          attrs: { checked: false },
          content: [{ type: "paragraph", content: [text("chưa xong")] }],
        },
      ],
    },
    { type: "image", attrs: { src: "file:///note/photo.png", alt: "ảnh" } },
  ],
};

describe("editor document model (FR2.AC1, FR2.AC2)", () => {
  it("keeps headings, bold, italic, lists, checkboxes and an image through save and load", () => {
    expect(roundTrip(sample)).toEqual(canonical(sample));
  });

  it("keeps Vietnamese diacritics exactly", () => {
    const result = JSON.stringify(roundTrip(sample));
    expect(result).toContain("Tiếng Việt: tiêu đề");
    expect(result).toContain("chưa xong");
  });

  it("keeps checkbox state", () => {
    const result = roundTrip(sample);
    const taskList = result.content?.find((node) => node.type === "taskList");
    const checked = taskList?.content?.map((item) => item.attrs?.checked);
    expect(checked).toEqual([true, false]);
  });

  it("keeps the image source", () => {
    const result = roundTrip(sample);
    const image = result.content?.find((node) => node.type === "image");
    expect(image?.attrs?.src).toBe("file:///note/photo.png");
  });

  it("saves and loads a note of about 100,000 characters quickly (FR2.AC3 model check)", () => {
    const paragraph = (index: number): JSONContent => ({
      type: "paragraph",
      content: [text(`Đoạn ${index}: ` + "chữ ".repeat(24))],
    });
    const big: JSONContent = {
      type: "doc",
      content: Array.from({ length: 1000 }, (_, i) => paragraph(i)),
    };
    const chars = schema.nodeFromJSON(big).textContent.length;
    expect(chars).toBeGreaterThan(95_000);
    const start = Date.now();
    const result = roundTrip(big);
    const elapsed = Date.now() - start;
    expect(schema.nodeFromJSON(result).textContent.length).toBe(chars);
    expect(elapsed).toBeLessThan(5000);
  });
});
