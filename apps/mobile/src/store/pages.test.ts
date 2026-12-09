import { describe, expect, it } from "vitest";
import { LocalStore } from ".";
import { openNodeDb } from "./node-db";
import { PageCycleError } from "./pages";

function newTestStore() {
  let now = 1000;
  return { store: new LocalStore(openNodeDb(), { now: () => now++ }) };
}

describe("sub-pages", () => {
  it("nests notes, hides them from the top level and lists them under their parent", () => {
    const { store } = newTestStore();
    const a = store.createNote({ title: "Study" });
    const b = store.createNote({ title: "Grammar" });
    const c = store.createNote({ title: "Tenses" });
    store.setParent(b.id, a.id);
    store.setParent(c.id, b.id);
    expect(store.listNotes({ kind: "all" }).map((n) => n.title)).toEqual(["Study"]);
    expect(store.listChildNotes(a.id).map((n) => n.title)).toEqual(["Grammar"]);
    expect(store.listNotes({ kind: "all" })[0]?.childCount).toBe(1);
    expect(store.ancestorsOf(c.id).map((n) => n.title)).toEqual(["Study", "Grammar"]);
    store.setParent(c.id, null);
    expect(store.ancestorsOf(c.id)).toEqual([]);
  });

  it("refuses a loop", () => {
    const { store } = newTestStore();
    const a = store.createNote({ title: "a" });
    const b = store.createNote({ title: "b" });
    store.setParent(b.id, a.id);
    expect(() => store.setParent(a.id, b.id)).toThrow(PageCycleError);
    expect(() => store.setParent(a.id, a.id)).toThrow(PageCycleError);
  });

  it("trashes a note's sub-pages with it and brings them back with it", () => {
    const { store } = newTestStore();
    const a = store.createNote({ title: "a" });
    const b = store.createNote({ title: "b" });
    const c = store.createNote({ title: "c" });
    const other = store.createNote({ title: "other" });
    store.setParent(b.id, a.id);
    store.setParent(c.id, b.id);
    store.deleteNote(a.id);
    // nothing is left hanging under a note that is gone, and the trash shows one item
    expect(store.listNotes({ kind: "all" }).map((n) => n.title)).toEqual(["other"]);
    expect(store.listTrash().map((i) => i.label)).toEqual(["a"]);
    store.restoreNote(a.id);
    expect(
      store
        .listNotes({ kind: "all" })
        .map((n) => n.title)
        .sort(),
    ).toEqual(["a", "other"]);
    expect(store.listChildNotes(a.id).map((n) => n.title)).toEqual(["b"]);
    expect(store.ancestorsOf(c.id).map((n) => n.title)).toEqual(["a", "b"]);
    expect(store.listTrash()).toEqual([]);
    void other;
  });

  it("does not bring back a sub-page that was trashed on its own earlier", () => {
    let now = 1000;
    const store = new LocalStore(openNodeDb(), { now: () => now });
    const a = store.createNote({ title: "a" });
    const b = store.createNote({ title: "b" });
    store.setParent(b.id, a.id);
    store.deleteNote(b.id); // first, on its own
    now += 120_000; // two minutes pass
    store.deleteNote(a.id);
    store.restoreNote(a.id);
    expect(store.listChildNotes(a.id)).toEqual([]);
    expect(store.listTrash().map((i) => i.label)).toEqual(["b"]);
  });

  it("deletes a trashed note's sub-pages for good with it", () => {
    const { store } = newTestStore();
    const a = store.createNote({ title: "a" });
    const b = store.createNote({ title: "b" });
    store.setParent(b.id, a.id);
    store.deleteNote(a.id);
    store.purgeNote(a.id);
    expect(store.listTrash()).toEqual([]);
    expect(store.getNote(b.id)).toBeUndefined();
  });

  it("syncs the nesting as an item and ignores a remote loop", () => {
    const { store } = newTestStore();
    const a = store.createNote({ title: "a" });
    const b = store.createNote({ title: "b" });
    store.setParent(b.id, a.id);
    const q = store.queuedItems(10).find((i) => i.kind === "page");
    expect(q).toMatchObject({ id: b.id, data: { parent: a.id } });
    store.setParent(b.id, null);
    expect(store.queuedItems(10).find((i) => i.kind === "page")?.data).toBeNull();
    store.applyRemoteItems([{ kind: "page", id: b.id, data: { parent: a.id }, deleted: false }]);
    // the local removal is still queued, so it wins; clear it, then apply a loop
    const rev = store.queuedItems(10).find((i) => i.kind === "page")!.rev;
    store.ackItem("page", b.id, rev);
    store.applyRemoteItems([{ kind: "page", id: b.id, data: { parent: a.id }, deleted: false }]);
    store.applyRemoteItems([{ kind: "page", id: a.id, data: { parent: b.id }, deleted: false }]);
    expect(store.parentOf(b.id)).toBe(a.id);
    expect(store.parentOf(a.id)).toBeNull();
  });
});
