/**
 * Notes written by the server (apps/api/internal/mdnote, from Markdown) must open in the editor as
 * the editor itself would have made them. Each testdata case holds the Markdown and the Yjs update
 * the Go code wrote for it; this opens the update with the real schema and compares.
 */
import fs from "node:fs";
import path from "node:path";
import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYDoc, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { baseExtensions } from "./extensions";
import { markdownToJson } from "./markdown";

const dir = path.resolve(__dirname, "../../api/internal/mdnote/testdata/cases");
const schema = getSchema(baseExtensions);

/** The document as ProseMirror JSON after one trip through the schema (defaults filled in). */
const pmJson = (doc: Y.Doc) =>
  yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(DOC_FRAGMENT_NAME), schema).toJSON();

describe("notes written by the Go server", () => {
  const cases = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
  it("has cases", () => expect(cases.length).toBeGreaterThan(0));
  for (const file of cases) {
    it(`${file} opens as the editor would make it`, () => {
      const md = fs.readFileSync(path.join(dir, file), "utf8");
      const update = Buffer.from(
        fs.readFileSync(path.join(dir, file.replace(/\.md$/, ".update")), "utf8").trim(),
        "base64",
      );
      const fromGo = new Y.Doc();
      Y.applyUpdate(fromGo, update);
      const expected = prosemirrorJSONToYDoc(schema, markdownToJson(md), DOC_FRAGMENT_NAME);
      expect(pmJson(fromGo)).toEqual(pmJson(expected));
    });
  }
});
