import { describe, expect, it } from "vitest";
import { LocalStore } from ".";
import { openNodeDb } from "./node-db";

describe("per-device note preferences (P11)", () => {
  it("lists pinned notes first, newest pin on top", () => {
    let now = 1000;
    const store = new LocalStore(openNodeDb(), { now: () => now++ });
    const a = store.createNote({ title: "a" });
    const b = store.createNote({ title: "b" });
    const c = store.createNote({ title: "c" });
    expect(store.listNotes({ kind: "all" }).map((n) => n.title)).toEqual(["c", "b", "a"]);
    store.setPinned(a.id, true);
    store.setPinned(b.id, true);
    expect(store.listNotes({ kind: "all" }).map((n) => [n.title, n.pinned])).toEqual([
      ["b", true],
      ["a", true],
      ["c", false],
    ]);
    store.setPinned(b.id, false);
    expect(store.listNotes({ kind: "all" }).map((n) => n.title)).toEqual(["a", "c", "b"]);
    expect(store.notePrefs(c.id)).toEqual({ pinned: false, locked: false, openedAt: null });
  });

  it("remembers recently opened notes, without notes in the trash", () => {
    let now = 1000;
    const store = new LocalStore(openNodeDb(), { now: () => now++ });
    const a = store.createNote({ title: "a" });
    const b = store.createNote({ title: "b" });
    store.markOpened(a.id);
    store.markOpened(b.id);
    store.markOpened(a.id);
    expect(store.recentNotes().map((n) => n.title)).toEqual(["a", "b"]);
    store.deleteNote(a.id);
    expect(store.recentNotes().map((n) => n.title)).toEqual(["b"]);
  });

  it("a locked note shows no snippet and is found by its title only", () => {
    const store = new LocalStore(openNodeDb());
    const n = store.createNote({ title: "Mật khẩu" });
    store.appendBody(n.id, new Uint8Array([0, 0]), "wifi nhà: 12345678");
    expect(store.search("wifi").map((h) => h.note.id)).toEqual([n.id]);
    store.setLocked(n.id, true);
    expect(store.search("wifi")).toEqual([]);
    expect(store.search("mat khau").map((h) => h.note.id)).toEqual([n.id]);
    const row = store.listNotes({ kind: "all" })[0]!;
    expect(row.locked).toBe(true);
    expect(row.snippet).toBe("");
    store.setLocked(n.id, false);
    expect(store.search("wifi").map((h) => h.note.id)).toEqual([n.id]);
  });

  it("finds a note by the name of its attachment", () => {
    const store = new LocalStore(openNodeDb());
    const n = store.createNote({ title: "Chi phí" });
    store.addAttachment({
      id: "att1",
      noteId: n.id,
      kind: "file",
      name: "hoa-don_thang-11.pdf",
      size: 10,
      localUri: "file:///x",
    });
    expect(store.search("hoa don").map((h) => h.note.id)).toEqual([n.id]);
    expect(store.search("thang 11").map((h) => h.note.id)).toEqual([n.id]);
  });

  it("preferences go with the note", () => {
    const store = new LocalStore(openNodeDb());
    const n = store.createNote({ title: "x" });
    store.setPinned(n.id, true);
    store.deleteNote(n.id);
    store.purgeNote(n.id);
    expect(store.notePrefs(n.id)).toEqual({ pinned: false, locked: false, openedAt: null });
  });
});
