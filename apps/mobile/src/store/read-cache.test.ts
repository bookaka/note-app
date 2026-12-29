import { describe, expect, it } from "vitest";
import { LocalStore } from "./index";
import { openNodeDb } from "./node-db";
import { ReadCache } from "./read-cache";

describe("ReadCache", () => {
  it("reads once until a write, and keeps the earlier object when nothing changed", () => {
    const cache = new ReadCache();
    let reads = 0;
    const get = (value: string) => cache.get("k", () => (reads++, [{ value }]));
    const first = get("a");
    expect(get("a")).toBe(first);
    expect(reads).toBe(1);
    cache.expire();
    expect(get("a")).toBe(first); // read again, and equal
    expect(reads).toBe(2);
    cache.expire();
    expect(get("b")).toEqual([{ value: "b" }]);
  });

  it("an edit of a text leaves alone what shows nothing of the text", () => {
    const cache = new ReadCache();
    let all = 0;
    let rest = 0;
    const read = () => {
      cache.get("all", () => all++);
      cache.get("rest", () => rest++, "rest");
    };
    read();
    cache.expire("text");
    read();
    expect([all, rest]).toEqual([2, 1]);
    cache.expire();
    read();
    expect([all, rest]).toEqual([3, 2]);
  });
});

describe("the store's shared reads", () => {
  it("follow every write, also one that failed half way, and the space", () => {
    const store = new LocalStore(openNodeDb());
    const all = () => store.listNotes({ kind: "all" }).map((n) => n.title);
    const a = store.createNote({ title: "A", tags: ["x"] });
    const step = store.createTask({ title: "T" });
    store.createTask({ title: "step", parentId: step.id });
    expect(all()).toEqual(["A"]);
    expect(store.listTags()).toEqual([{ tag: "x", count: 1 }]);
    expect(store.subtasksOf(step.id).map((t) => t.title)).toEqual(["step"]);

    store.appendBody(a.id, new Uint8Array([0, 0]), "see [[B]]");
    expect(store.listNotes({ kind: "all" })[0]!.snippet).toBe("see B"); // the link reads as its title
    expect(store.noteLinks(a.id).outgoing).toEqual([{ title: "B", id: null }]);
    const b = store.createNote({ title: "B" });
    expect(store.noteLinks(a.id).outgoing).toEqual([{ title: "B", id: b.id }]);
    expect(store.noteLinks(b.id).backlinks).toEqual([{ id: a.id, title: "A" }]);
    expect(
      store
        .noteTitles()
        .map((n) => n.title)
        .sort(),
    ).toEqual(["A", "B"]);

    expect(() => store.createNote({ title: "C", folderId: "nope" })).toThrow();
    expect(all().sort()).toEqual(["A", "B"]);
    store.setStyle(a.id, { color: "blue", icon: "" });
    expect(store.listStyles()[a.id]?.color).toBe("blue");
    store.setSetting("language", "vi");
    expect(store.getSetting("language")).toBe("vi");

    store.useSpace("someone-else");
    expect(all()).toEqual([]);
    expect(store.listStyles()).toEqual({});
    expect(store.subtasksOf(step.id)).toEqual([]);
    expect(store.getSetting("language")).toBe("vi"); // settings belong to the device
  });

  it("noteTitles keeps the order and the choice of the list of all notes", () => {
    let now = 1;
    const store = new LocalStore(openNodeDb(), { now: () => now++ });
    const ids = ["a", "b", "c", "d"].map((title) => store.createNote({ title }).id);
    store.setPinned(ids[1]!, true);
    store.setParent(ids[3]!, ids[0]!);
    store.deleteNote(ids[2]!);
    expect(store.noteTitles()).toEqual(
      store.listNotes({ kind: "all" }).map((n) => ({ id: n.id, title: n.title })),
    );
  });
});
