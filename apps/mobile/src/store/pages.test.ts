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

  it("shows a sub-page at the top level again when its parent is deleted", () => {
    const { store } = newTestStore();
    const a = store.createNote({ title: "a" });
    const b = store.createNote({ title: "b" });
    store.setParent(b.id, a.id);
    store.deleteNote(a.id);
    expect(store.listNotes({ kind: "all" }).map((n) => n.title)).toEqual(["b"]);
    expect(store.ancestorsOf(b.id)).toEqual([]);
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
