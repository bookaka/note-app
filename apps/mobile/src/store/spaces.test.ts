import { describe, expect, it } from "vitest";
import { LocalStore } from "./index";
import { openNodeDb } from "./node-db";
import { faultyDb, snapshot } from "./test-support";

const ACCOUNT = "user-1";

/** A store with one guest note (in a folder, tagged, with a body, one trashed note). */
function guestStore(db = openNodeDb()) {
  const store = new LocalStore(db, { now: () => 1_700_000_000_000 });
  const folder = store.createFolder("Work", null);
  const note = store.createNote({ folderId: folder.id, title: "Guest note", tags: ["plan"] });
  store.appendBody(note.id, new Uint8Array([1, 2, 3]), "guest body text");
  const binned = store.createNote({ title: "Binned" });
  store.deleteNote(binned.id);
  return { db, store, folder, note, binned };
}

describe("spaces", () => {
  it("starts in the guest space", () => {
    const { store } = guestStore();
    expect(store.space).toBe("guest");
    expect(store.spaceCounts("guest")).toEqual({ notes: 2, folders: 1 });
  });

  it("useSpace hides the other space from lists, search, tags, trash and the folder tree", () => {
    const { store } = guestStore();
    let told = 0;
    store.subscribe(() => told++);
    store.useSpace(ACCOUNT);
    expect(told).toBe(1);
    expect(store.space).toBe(ACCOUNT);
    expect(store.listNotes({ kind: "all" })).toEqual([]);
    expect(store.search("guest")).toEqual([]);
    expect(store.listTags()).toEqual([]);
    expect(store.listTrash()).toEqual([]);
    expect(store.folderTree()).toEqual([]);
    const own = store.createNote({ title: "Account note" });
    expect(store.listNotes({ kind: "all" }).map((n) => n.id)).toEqual([own.id]);
    store.useSpace("guest");
    expect(store.listNotes({ kind: "all" }).map((n) => n.title)).toEqual(["Guest note"]);
  });

  it("adoptGuest moves notes, folders, bodies and outbox rows and leaves the guest space empty", () => {
    const { db, store, note } = guestStore();
    const outboxBefore = db.get<{ n: number }>("SELECT count(*) AS n FROM outbox")?.n ?? 0;
    store.useSpace(ACCOUNT);
    let told = 0;
    store.subscribe(() => told++);
    expect(store.adoptGuest(ACCOUNT)).toBe(2);
    expect(told).toBe(1);
    expect(store.spaceCounts("guest")).toEqual({ notes: 0, folders: 0 });
    expect(store.spaceCounts(ACCOUNT)).toEqual({ notes: 2, folders: 1 });
    expect(db.get<{ n: number }>("SELECT count(*) AS n FROM outbox WHERE space = 'guest'")?.n).toBe(
      0,
    );
    expect(
      db.get<{ n: number }>("SELECT count(*) AS n FROM outbox WHERE space = ?", ACCOUNT)?.n,
    ).toBe(outboxBefore);
    expect(store.listNotes({ kind: "all" }).map((n) => n.id)).toEqual([note.id]);
    expect(store.search("guest body").map((h) => h.note.id)).toEqual([note.id]);
    expect(store.listTrash()).toHaveLength(1);
    expect(store.loadBody(note.id).length).toBeGreaterThan(0);
  });

  it("wipeSpace leaves nothing of that space and does not touch the guest space", () => {
    const db = openNodeDb();
    const store = new LocalStore(db, { now: () => 1_700_000_000_000 });
    const guest = store.createNote({ title: "Stays" });
    store.appendBody(guest.id, new Uint8Array([9]), "stays text");
    store.useSpace(ACCOUNT);
    const f = store.createFolder("Mine", null);
    const n = store.createNote({ folderId: f.id, title: "Goes" });
    store.appendBody(n.id, new Uint8Array([1]), "goes text");
    db.run("INSERT INTO sync_state (space, cursor) VALUES (?, 7)", ACCOUNT);
    db.run("INSERT INTO doc_queue (note_id, space, queued_at) VALUES (?, ?, 1)", n.id, ACCOUNT);
    db.run(
      "INSERT INTO sync_warnings (space, entity, entity_id, code, at) VALUES (?, 'note', ?, 'x', 1)",
      ACCOUNT,
      n.id,
    );
    store.wipeSpace(ACCOUNT);
    for (const [table, where] of [
      ["notes", "space = ?"],
      ["folders", "space = ?"],
      ["outbox", "space = ?"],
      ["sync_state", "space = ?"],
      ["doc_queue", "space = ?"],
      ["sync_warnings", "space = ?"],
    ] as const) {
      expect(
        db.get<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, ACCOUNT)?.n,
        table,
      ).toBe(0);
    }
    expect(
      db.get<{ n: number }>("SELECT count(*) AS n FROM note_bodies WHERE note_id = ?", n.id)?.n,
    ).toBe(0);
    expect(
      db.get<{ n: number }>("SELECT count(*) AS n FROM note_text WHERE note_id = ?", n.id)?.n,
    ).toBe(0);
    expect(
      db.get<{ n: number }>("SELECT count(*) AS n FROM search WHERE note_id = ?", n.id)?.n,
    ).toBe(0);
    store.useSpace("guest");
    expect(store.listNotes({ kind: "all" }).map((x) => x.id)).toEqual([guest.id]);
    expect(store.search("stays").map((h) => h.note.id)).toEqual([guest.id]);
  });

  it("a fault inside wipeSpace changes nothing", () => {
    const inner = openNodeDb();
    const { store } = guestStore(inner);
    const before = snapshot(inner);
    for (let fail = 1; fail <= 12; fail++) {
      try {
        new LocalStore(faultyDb(inner, fail), { now: () => 1_700_000_000_000 }).wipeSpace("guest");
      } catch {
        // the injected fault
      }
      if (snapshot(inner) !== before) {
        // Only a run that never reached the fault (the wipe completed) may change the data.
        expect(store.spaceCounts("guest")).toEqual({ notes: 0, folders: 0 });
        return;
      }
    }
    throw new Error("the wipe never completed within 12 statements");
  });

  it("unsentCount counts outbox rows and pending bodies of the current space", () => {
    const { db, store, note } = guestStore();
    const outbox =
      db.get<{ n: number }>("SELECT count(*) AS n FROM outbox WHERE space = 'guest'")?.n ?? 0;
    expect(store.unsentCount()).toBe(outbox + 1);
    db.run("UPDATE note_bodies SET pending = 0 WHERE note_id = ?", note.id);
    expect(store.unsentCount()).toBe(outbox);
    store.useSpace(ACCOUNT);
    expect(store.unsentCount()).toBe(0);
  });
});
