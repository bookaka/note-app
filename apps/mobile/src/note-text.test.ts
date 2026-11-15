import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { base64ToBytes } from "@note/shared";
import { plainText } from "./note-text";
import { FIXTURE_DIR } from "./yjs-fixtures/paths";

function fixtureDoc(name: string): { doc: Y.Doc; text: string } {
  const f = JSON.parse(readFileSync(join(FIXTURE_DIR, `${name}.json`), "utf8")) as {
    updates: string[];
    expected: { text: string };
  };
  const doc = new Y.Doc();
  for (const u of f.updates) Y.applyUpdate(doc, base64ToBytes(u));
  return { doc, text: f.expected.text };
}

describe("plainText", () => {
  for (const name of [
    "formatted-sample",
    "concurrent-same-paragraph",
    "emoji-offsets",
    "deletes-and-image",
  ]) {
    it(`reads the text of ${name}, one line per block`, () => {
      const { doc, text } = fixtureDoc(name);
      const plain = plainText(doc);
      expect(plain.replace(/\n/g, "")).toBe(text);
      expect(plain).not.toMatch(/<[a-z]+>/); // no formatting tags
    });
  }

  it("puts each block on its own line", () => {
    const { doc } = fixtureDoc("formatted-sample");
    expect(plainText(doc).split("\n").length).toBeGreaterThan(3);
  });

  it("is empty for an empty document", () => {
    expect(plainText(new Y.Doc())).toBe("");
  });
});
