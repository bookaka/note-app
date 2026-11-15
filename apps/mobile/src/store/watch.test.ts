import { describe, expect, it } from "vitest";
import { LocalStore } from "./index";
import { openNodeDb } from "./node-db";
import { sameValue, watchQuery } from "./watch";

describe("sameValue", () => {
  it("compares query results by value", () => {
    expect(sameValue([{ a: 1, b: ["x"] }], [{ a: 1, b: ["x"] }])).toBe(true);
    expect(sameValue([{ a: 1 }], [{ a: 2 }])).toBe(false);
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameValue(null, undefined)).toBe(false);
    expect(sameValue("vi", "vi")).toBe(true);
    expect(sameValue([1, 2], [1, 2, 3])).toBe(false);
  });
});

describe("watchQuery", () => {
  it("calls back only when the query's result changed", () => {
    const store = new LocalStore(openNodeDb());
    let language = 0;
    let list = 0;
    const language$ = watchQuery(
      store,
      (s) => s.getSetting("language"),
      () => language++,
    );
    const list$ = watchQuery(
      store,
      (s) => s.listNotes({ kind: "all" }),
      () => list++,
    );

    const n = store.createNote({});
    expect(list).toBe(1);
    expect(language).toBe(0);

    store.appendBody(n.id, new Uint8Array([0, 0]), "same text");
    expect(list).toBe(2); // updated_at and snippet changed
    store.setSetting("language", "vi");
    expect(language).toBe(1);
    expect(list).toBe(2);

    language$.stop();
    list$.stop();
    store.setSetting("language", "en");
    expect(language).toBe(1);
  });

  it("reads with the latest query it is given", () => {
    const store = new LocalStore(openNodeDb());
    let calls = 0;
    let tag = "a";
    watchQuery(
      store,
      (s) => s.listNotes({ kind: "tag", tag }),
      () => calls++,
    );
    store.createNote({ tags: ["b"] });
    expect(calls).toBe(0);
    tag = "b";
    store.createNote({ tags: ["c"] });
    expect(calls).toBe(1);
  });
});

describe("watchQuery.seen", () => {
  it("compares later results with the value the screen last showed", () => {
    const store = new LocalStore(openNodeDb());
    const a = store.createNote({ tags: ["a"] });
    let calls = 0;
    let tag = "a";
    const w = watchQuery(
      store,
      (s) => s.listNotes({ kind: "tag", tag }),
      () => calls++,
    );
    // The screen switches to tag "b" and shows its (empty) list.
    tag = "b";
    w.seen(store.listNotes({ kind: "tag", tag }));
    // A write that leaves "b" empty but changes "a" must not call back...
    store.updateNote(a.id, { title: "x" });
    expect(calls).toBe(0);
    // ...and one that changes "b" must.
    store.updateNote(a.id, { tags: ["b"] });
    expect(calls).toBe(1);
  });
});
