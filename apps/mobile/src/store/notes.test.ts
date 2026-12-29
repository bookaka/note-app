import { describe, expect, it } from "vitest";
import { RESTORE_WINDOW_MS } from "./context";
import { FolderInTrashError, createFolder, deleteFolder } from "./folders";
import {
  NoteNotFoundError,
  createNote,
  deleteNote,
  discardIfEmpty,
  getNote,
  listNotes,
  listTags,
  moveNote,
  purgeNote,
  restoreNote,
  updateNote,
} from "./notes";
import { pendingOutbox } from "./outbox";
import { InvalidTagError } from "./text";
import { makeTestStoreContext, snapshot } from "./test-support";

function clock(start = 1_700_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("notes", () => {
  it("create writes the note at version 0 and an outbox create row", () => {
    const ctx = makeTestStoreContext();
    const f = createFolder(ctx, "f", null);
    const n = createNote(ctx, { folderId: f.id, title: "Họp" });
    expect(getNote(ctx, n.id)).toMatchObject({
      folderId: f.id,
      title: "Họp",
      tags: [],
      version: 0,
      deletedAt: null,
    });
    const last = pendingOutbox(ctx).at(-1);
    expect(last).toMatchObject({ entity: "note", entityId: n.id, op: "create" });
  });

  it("update of title and tags writes one outbox update and cleans tags", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, {});
    const before = pendingOutbox(ctx).length;
    const u = updateNote(ctx, n.id, { title: "Kế hoạch", tags: ["Họp", "họp", " Ý tưởng "] });
    expect(u.title).toBe("Kế hoạch");
    expect(u.tags).toEqual(["họp", "ý tưởng"]);
    expect(
      pendingOutbox(ctx)
        .slice(before)
        .map((r) => r.op),
    ).toEqual(["update"]);
    expect(() => updateNote(ctx, n.id, { tags: ["x".repeat(65)] })).toThrow(InvalidTagError);
    expect(() => updateNote(ctx, "nope", { title: "x" })).toThrow(NoteNotFoundError);
  });

  it("lists are newest first, by folder, top level and tag, without deleted notes", () => {
    const c = clock();
    const ctx = makeTestStoreContext(c.now);
    const f = createFolder(ctx, "f", null);
    const a = createNote(ctx, { folderId: f.id, title: "a" });
    c.advance(10);
    const b = createNote(ctx, { title: "b" });
    c.advance(10);
    const d = createNote(ctx, { folderId: f.id, title: "d" });
    updateNote(ctx, a.id, { tags: ["Họp"] });
    c.advance(10);
    deleteNote(ctx, d.id);
    expect(listNotes(ctx, { kind: "all" }).map((n) => n.title)).toEqual(["a", "b"]);
    expect(listNotes(ctx, { kind: "folder", id: f.id }).map((n) => n.title)).toEqual(["a"]);
    expect(listNotes(ctx, { kind: "folder", id: null }).map((n) => n.title)).toEqual(["b"]);
    expect(listNotes(ctx, { kind: "tag", tag: "HỌP" }).map((n) => n.id)).toEqual([a.id]);
    expect(listTags(ctx)).toEqual([{ tag: "họp", count: 1 }]);
    expect(b.id).toBeTruthy();
  });

  it("rows carry a snippet of the body text", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, {});
    ctx.db.run("INSERT INTO note_text (note_id, text) VALUES (?, ?)", n.id, "x".repeat(300));
    expect(listNotes(ctx, { kind: "all" })[0]?.snippet).toHaveLength(120);
  });

  it("a [[link]] in the snippet reads as its title", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, {});
    ctx.db.run(
      "INSERT INTO note_text (note_id, text) VALUES (?, ?)",
      n.id,
      "Xem [[Khóa SAA | Mục lục]] nhé",
    );
    expect(listNotes(ctx, { kind: "all" })[0]?.snippet).toBe("Xem Khóa SAA | Mục lục nhé");
  });

  it("moving into a binned folder is refused and changes nothing", () => {
    const ctx = makeTestStoreContext();
    const f = createFolder(ctx, "f", null);
    const n = createNote(ctx, {});
    deleteFolder(ctx, f.id);
    const before = snapshot(ctx.db);
    expect(() => moveNote(ctx, n.id, f.id)).toThrow(FolderInTrashError);
    expect(() => createNote(ctx, { folderId: f.id })).toThrow(FolderInTrashError);
    expect(snapshot(ctx.db)).toBe(before);
    const g = createFolder(ctx, "g", null);
    expect(moveNote(ctx, n.id, g.id).folderId).toBe(g.id);
    expect(pendingOutbox(ctx).at(-1)?.op).toBe("move");
  });

  it("delete keeps the note for 30 days; restore brings it back, at the top when its folder is binned", () => {
    const c = clock();
    const ctx = makeTestStoreContext(c.now);
    const f = createFolder(ctx, "f", null);
    const n = createNote(ctx, { folderId: f.id });
    deleteNote(ctx, n.id);
    const binned = getNote(ctx, n.id);
    expect(binned?.deletedAt).toBe(c.now());
    expect(binned?.purgeAfter).toBe(c.now() + RESTORE_WINDOW_MS);
    expect(pendingOutbox(ctx).at(-1)?.op).toBe("delete");
    deleteFolder(ctx, f.id);
    const r = restoreNote(ctx, n.id);
    expect(r.movedToTop).toBe(true);
    expect(r.note).toMatchObject({ folderId: null, deletedAt: null, purgeAfter: null });
    expect(pendingOutbox(ctx).at(-1)?.op).toBe("restore");
    const m = createNote(ctx, {});
    deleteNote(ctx, m.id);
    expect(restoreNote(ctx, m.id).movedToTop).toBe(false);
  });

  it("purge removes the note, its body, text and search row", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, {});
    ctx.db.run(
      "INSERT INTO note_bodies (note_id, data) VALUES (?, ?)",
      n.id,
      new Uint8Array([0, 0]),
    );
    ctx.db.run("INSERT INTO note_text (note_id, text) VALUES (?, 'x')", n.id);
    purgeNote(ctx, n.id);
    expect(getNote(ctx, n.id)).toBeUndefined();
    expect(ctx.db.all("SELECT * FROM note_bodies")).toEqual([]);
    expect(ctx.db.all("SELECT * FROM note_text")).toEqual([]);
    expect(pendingOutbox(ctx).at(-1)).toMatchObject({ entityId: n.id, op: "purge" });
  });

  it("an untouched new note is discarded without leaving an outbox row", () => {
    const ctx = makeTestStoreContext();
    const before = snapshot(ctx.db);
    const empty = createNote(ctx, {});
    expect(discardIfEmpty(ctx, empty.id)).toBe(true);
    expect(getNote(ctx, empty.id)).toBeUndefined();
    expect(pendingOutbox(ctx).filter((r) => r.entityId === empty.id)).toEqual([]);
    expect(snapshot(ctx.db)).toBe(before);

    const titled = createNote(ctx, { title: "keep" });
    expect(discardIfEmpty(ctx, titled.id)).toBe(false);
    const withText = createNote(ctx, {});
    ctx.db.run("INSERT INTO note_text (note_id, text) VALUES (?, 'body')", withText.id);
    expect(discardIfEmpty(ctx, withText.id)).toBe(false);
    expect(getNote(ctx, withText.id)).toBeDefined();
  });

  it("a binned empty note is not discarded: it stays in the trash", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, {});
    deleteNote(ctx, n.id);
    expect(discardIfEmpty(ctx, n.id)).toBe(false);
    expect(getNote(ctx, n.id)?.deletedAt).not.toBeNull();
  });

  it("create can tag the note (＋ while a tag is shown), cleaned like updates", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, { tags: [" Meeting "] });
    expect(n.tags).toEqual(["meeting"]);
    expect(listNotes(ctx, { kind: "tag", tag: "meeting" }).map((r) => r.id)).toEqual([n.id]);
    expect(pendingOutbox(ctx).at(-1)).toMatchObject({ op: "create" });
    expect(JSON.stringify(pendingOutbox(ctx).at(-1))).toContain("meeting");
    expect(() => createNote(ctx, { tags: ["x".repeat(65)] })).toThrow(InvalidTagError);
  });
});
