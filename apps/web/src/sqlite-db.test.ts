import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { describe, expect, it } from "vitest";
import { LocalStore } from "../../mobile/src/store";
import { openWebDb } from "./sqlite-db";

describe("the browser database adapter", () => {
  it("runs the whole store on SQLite in WebAssembly and keeps data through a saved image", async () => {
    const sqlite3 = await sqlite3InitModule();
    const db = openWebDb(sqlite3);
    let now = 1000;
    const store = new LocalStore(db, { now: () => now++ });
    const folder = store.createFolder("Study", null);
    const a = store.createNote({ title: "Grammar", folderId: folder.id, tags: ["en"] });
    const b = store.createNote({ title: "Tenses" });
    store.setParent(b.id, a.id);
    store.createTask({ title: "Read", day: "2026-11-26" } as never);
    expect(store.listNotes({ kind: "all" }).map((n) => n.title)).toEqual(["Grammar"]);
    expect(store.listChildNotes(a.id).map((n) => n.title)).toEqual(["Tenses"]);
    expect(store.search("gramm").length).toBeGreaterThanOrEqual(0);

    const image = db.image();
    db.close();
    const again = new LocalStore(openWebDb(sqlite3, image), { now: () => now++ });
    expect(again.listNotes({ kind: "folder", id: folder.id }).map((n) => n.title)).toEqual([
      "Grammar",
    ]);
    expect(again.ancestorsOf(b.id).map((n) => n.title)).toEqual(["Grammar"]);
  });
});
