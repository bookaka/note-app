import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { plainText } from "./note-text";
import {
  bodyText,
  diffLines,
  hasChanges,
  onRestore,
  replaceWithVersion,
  requestRestore,
  versionText,
} from "./versions";

function docWith(...paragraphs: string[]): Y.Doc {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment(DOC_FRAGMENT_NAME);
  frag.insert(
    0,
    paragraphs.map((p) => {
      const el = new Y.XmlElement("paragraph");
      el.insert(0, [new Y.XmlText(p)]);
      return el;
    }),
  );
  return doc;
}

describe("version restore", () => {
  it("replaces the text with the version's as one edit that another device can apply", () => {
    const version = Y.encodeStateAsUpdate(docWith("Hôm qua", "danh sách cũ"));
    const current = docWith("Hôm nay đã sửa");
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(current));

    const updates: Uint8Array[] = [];
    current.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin === "restore") updates.push(u);
    });
    replaceWithVersion(current, version, "restore");
    expect(updates).toHaveLength(1);
    expect(plainText(current)).toBe(versionText(version));
    expect(plainText(current)).toContain("danh sách cũ");
    expect(plainText(current)).not.toContain("Hôm nay");

    // The restore travels as an ordinary update.
    Y.applyUpdate(other, updates[0]!);
    expect(plainText(other)).toBe(plainText(current));
  });

  it("keeps edits made meanwhile on another device after the restore", () => {
    const version = Y.encodeStateAsUpdate(docWith("bản cũ"));
    const a = docWith("bản mới");
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const p = new Y.XmlElement("paragraph");
    p.insert(0, [new Y.XmlText("viết thêm trên máy B")]);
    b.getXmlFragment(DOC_FRAGMENT_NAME).push([p]);
    replaceWithVersion(a, version, "restore");
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(plainText(a)).toBe(plainText(b));
    expect(plainText(a)).toContain("bản cũ");
    expect(plainText(a)).toContain("viết thêm trên máy B");
  });

  it("hands a restore to the open note only", () => {
    const got: number[] = [];
    const stop = onRestore("n1", (s) => got.push(s.length));
    expect(requestRestore("n1", new Uint8Array([1, 2]))).toBe(true);
    expect(requestRestore("n2", new Uint8Array([1]))).toBe(false);
    stop();
    expect(requestRestore("n1", new Uint8Array([1]))).toBe(false);
    expect(got).toEqual([2]);
  });
});

describe("comparing a version with the note now", () => {
  it("marks the lines only the note has, only the version has, and both", () => {
    const d = diffLines("Title\nkept\nnew line\nend", "Title\nkept\nold line\nend");
    expect(d).toEqual([
      { kind: "same", text: "Title" },
      { kind: "same", text: "kept" },
      { kind: "del", text: "new line" },
      { kind: "add", text: "old line" },
      { kind: "same", text: "end" },
    ]);
    expect(hasChanges(d)).toBe(true);
  });

  it("handles empty sides and identical text", () => {
    expect(diffLines("", "a")).toEqual([{ kind: "add", text: "a" }]);
    expect(diffLines("a", "")).toEqual([{ kind: "del", text: "a" }]);
    expect(hasChanges(diffLines("a\nb", "a\nb"))).toBe(false);
    expect(diffLines("", "")).toEqual([]);
  });

  it("reads the text of a stored body", () => {
    const doc = docWith("one", "two");
    expect(bodyText([Y.encodeStateAsUpdate(doc)])).toBe(plainText(doc));
  });

  it("a restore can be undone with the state from before it", () => {
    const current = docWith("now");
    const version = Y.encodeStateAsUpdate(docWith("then"));
    const before = Y.encodeStateAsUpdate(current);
    replaceWithVersion(current, version, "restore");
    expect(plainText(current)).toContain("then");
    replaceWithVersion(current, before, "restore");
    expect(plainText(current)).toContain("now");
    expect(plainText(current)).not.toContain("then");
  });
});
