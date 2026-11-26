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
  restoreStored,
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

  it("an identical long note is all unchanged, and a long note with one change shows just that", () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `line ${i}`);
    const same = diffLines(lines.join("\n"), lines.join("\n"));
    expect(hasChanges(same)).toBe(false);
    const edited = [...lines];
    edited[1000] = "changed";
    const d = diffLines(lines.join("\n"), edited.join("\n"));
    expect(d.filter((l) => l.kind !== "same")).toEqual([
      { kind: "del", text: "line 1000" },
      { kind: "add", text: "changed" },
    ]);
  });

  it("a restore can be undone on the stored body when the editor is gone", () => {
    const stored = [Y.encodeStateAsUpdate(docWith("restored text"))];
    const appended: [Uint8Array, string][] = [];
    const store = {
      loadBody: () => stored,
      appendBody: (_id: string, u: Uint8Array, text: string) => appended.push([u, text]),
    };
    restoreStored(store, "n1", Y.encodeStateAsUpdate(docWith("what it was before")));
    expect(appended).toHaveLength(1);
    expect(appended[0]![1]).toBe("what it was before");
    const check = new Y.Doc();
    Y.applyUpdate(check, stored[0]!);
    Y.applyUpdate(check, appended[0]![0]);
    expect(plainText(check)).toBe("what it was before");
  });
});
