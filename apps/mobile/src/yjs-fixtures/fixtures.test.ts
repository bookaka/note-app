// Checks the Yjs fixtures exported for the Go server (P3a-api T1): every fixture must load into a
// Y.Doc and produce the recorded ProseMirror document and text.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { yDocToProsemirrorJSON } from "@tiptap/y-tiptap";
import { getSchema, type JSONContent } from "@tiptap/core";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { base64ToBytes, DOC_FRAGMENT_NAME } from "@note/shared";
import { baseExtensions } from "../../editor-web/extensions";
import { FIXTURE_DIR } from "./paths";

interface Fixture {
  name: string;
  description: string;
  updates: string[];
  expected: { text: string; prosemirror: JSONContent };
}

const schema = getSchema(baseExtensions);
const files = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith(".json"));

describe("exported Yjs fixtures", () => {
  it("has the seven planned fixtures", () => {
    expect(files.sort()).toEqual([
      "concurrent-same-paragraph.json",
      "deletes-and-image.json",
      "emoji-offsets.json",
      "formatted-sample.json",
      "large-note.json",
      "same-position-and-overlapping-delete.json",
      "typing-history.json",
    ]);
  });

  for (const file of files) {
    it(`${file} loads and matches its recorded document`, () => {
      const fixture = JSON.parse(readFileSync(join(FIXTURE_DIR, file), "utf8")) as Fixture;
      expect(fixture.updates.length).toBeGreaterThan(0);
      const doc = new Y.Doc();
      for (const update of fixture.updates) Y.applyUpdate(doc, base64ToBytes(update));
      const json = yDocToProsemirrorJSON(doc, DOC_FRAGMENT_NAME) as JSONContent;
      expect(json).toEqual(fixture.expected.prosemirror);
      expect(schema.nodeFromJSON(json).textContent).toBe(fixture.expected.text);
    });
  }

  it("the large note has about 100,000 characters", () => {
    const fixture = JSON.parse(
      readFileSync(join(FIXTURE_DIR, "large-note.json"), "utf8"),
    ) as Fixture;
    expect(fixture.expected.text.length).toBeGreaterThan(95_000);
  });
});
