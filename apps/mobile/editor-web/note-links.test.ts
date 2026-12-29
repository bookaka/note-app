import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { baseExtensions } from "./extensions";
import { findNoteLinks } from "./note-links";

const schema = getSchema(baseExtensions);

describe("note links in the editor", () => {
  it("finds each [[Title]] with its place in the document", () => {
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Xem [[AWS SAA | Tuần 1]] và [[EC2]], không phải [[ ]]." },
          ],
        },
      ],
    });
    const links = findNoteLinks(doc);
    expect(links.map((l) => l.title)).toEqual(["AWS SAA | Tuần 1", "EC2"]);
    const first = links[0]!;
    expect(doc.textBetween(first.from, first.to)).toBe("[[AWS SAA | Tuần 1]]");
  });

  it("leaves [[ ]] in code alone", () => {
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        { type: "codeBlock", content: [{ type: "text", text: "if [[ -f x ]]; then" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "[[ -n a ]]", marks: [{ type: "code" }] },
            { type: "text", text: " và [[EC2]]" },
          ],
        },
      ],
    });
    expect(findNoteLinks(doc).map((l) => l.title)).toEqual(["EC2"]);
  });
});
