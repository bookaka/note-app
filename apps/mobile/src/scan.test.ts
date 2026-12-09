import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { describe, expect, it } from "vitest";
import { scanBlocks, scanBody, scanMarkdown, scanTitle } from "./scan";

describe("scanBlocks", () => {
  it("groups bullets and boxes, and keeps blank lines as paragraph breaks", () => {
    const blocks = scanBlocks(
      "Weekly plan\n\n• call Lan\n• send invoice\n\n☐ buy milk\n[x] pay rent\nThanks",
    );
    expect(blocks).toEqual([
      { p: "Weekly plan" },
      { bullets: ["call Lan", "send invoice"] },
      {
        todo: [
          { text: "buy milk", done: false },
          { text: "pay rent", done: true },
        ],
      },
      { p: "Thanks" },
    ]);
  });

  it("joins a wrapped sentence but not separate short lines", () => {
    expect(
      scanBlocks("The meeting moved to the afternoon because the\nroom was taken by another team."),
    ).toEqual([
      {
        p: "The meeting moved to the afternoon because the room was taken by another team.",
      },
    ]);
    expect(scanBlocks("Milk 25.000\nEggs 40.000\nTotal 65.000")).toEqual([
      { p: "Milk 25.000" },
      { p: "Eggs 40.000" },
      { p: "Total 65.000" },
    ]);
  });

  it("accepts the recognizer's lines as an array and ignores empty text", () => {
    expect(scanBlocks(["a b", "c d"])).toEqual([{ p: "a b" }, { p: "c d" }]);
    expect(scanBlocks("  \n \n")).toEqual([]);
  });
});

describe("scanTitle and scanMarkdown", () => {
  it("takes the first line as the title and leaves the rest", () => {
    const { title, rest } = scanTitle(scanBlocks("Cafe Nhà\nTotal 65.000"));
    expect(title).toBe("Cafe Nhà");
    expect(rest).toEqual([{ p: "Total 65.000" }]);
  });
  it("keeps a lone line in the body as well as the title", () => {
    const { title, rest } = scanTitle(scanBlocks("just one line"));
    expect(title).toBe("just one line");
    expect(rest).toHaveLength(1);
  });
  it("writes markdown for the editor", () => {
    expect(
      scanMarkdown([{ p: "Hi" }, { bullets: ["a", "b"] }, { todo: [{ text: "c", done: true }] }]),
    ).toBe("Hi\n\n- a\n- b\n\n- [x] c");
  });
});

describe("scanBody", () => {
  it("builds the note body with the photo last, and plain text for search", () => {
    const { update, text } = scanBody(
      [{ p: "Total 65.000" }, { bullets: ["tea"] }, { todo: [{ text: "pay", done: false }] }],
      "photo-1",
    );
    expect(text).toContain("Total 65.000");
    expect(text).toContain("pay");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, update);
    const xml = doc.getXmlFragment(DOC_FRAGMENT_NAME).toString();
    expect(xml).toContain("<bulletlist>");
    expect(xml).toContain("<tasklist>");
    expect(xml).toContain('src="att:photo-1"');
    expect(xml.indexOf("att:photo-1")).toBeGreaterThan(xml.indexOf("tasklist"));
  });
});
