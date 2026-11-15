import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DAY_MS } from "./context";
import { LocalStore } from "./index";
import { openNodeDb } from "./node-db";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("LocalStore", () => {
  it("tells listeners after every committed write, not for reads or failed writes", () => {
    const store = new LocalStore(openNodeDb());
    let calls = 0;
    const off = store.subscribe(() => calls++);
    const f = store.createFolder("A", null);
    const n = store.createNote({ folderId: f.id });
    expect(calls).toBe(2);
    store.listNotes({ kind: "all" });
    store.folderTree();
    store.search("a");
    expect(calls).toBe(2);
    expect(() => store.renameFolder(f.id, "")).toThrow();
    expect(calls).toBe(2);
    store.appendBody(n.id, new Uint8Array([0, 0]), "x");
    expect(calls).toBe(3);
    off();
    store.deleteNote(n.id);
    expect(calls).toBe(3);
  });

  it("a listener that throws does not undo the write or stop the others", () => {
    const store = new LocalStore(openNodeDb());
    let other = 0;
    store.subscribe(() => {
      throw new Error("bad listener");
    });
    store.subscribe(() => other++);
    const n = store.createNote({ title: "kept" });
    expect(store.getNote(n.id)?.title).toBe("kept");
    expect(other).toBe(1);
  });

  it("purges expired trash when it opens", () => {
    const db = openNodeDb();
    let t = 1_700_000_000_000;
    const first = new LocalStore(db, { now: () => t });
    const n = first.createNote({ title: "old" });
    first.deleteNote(n.id);
    t += 31 * DAY_MS;
    const again = new LocalStore(db, { now: () => t });
    expect(again.getNote(n.id)).toBeUndefined();
  });

  it("keeps settings and data across reopening the same file", () => {
    const dir = mkdtempSync(join(tmpdir(), "note-store-"));
    dirs.push(dir);
    const file = join(dir, "notes.db");
    const a = new LocalStore(openNodeDb(file));
    expect(a.getSetting("language")).toBeNull();
    a.setSetting("language", "vi");
    const n = a.createNote({ title: "persisted" });
    a.close();
    const b = new LocalStore(openNodeDb(file));
    expect(b.getSetting("language")).toBe("vi");
    expect(b.getNote(n.id)?.title).toBe("persisted");
    b.close();
  });
});
