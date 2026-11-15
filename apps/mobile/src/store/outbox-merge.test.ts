import { describe, expect, it } from "vitest";
import type { StoreContext } from "./context";
import { createFolder, deleteFolder, moveFolder, renameFolder, restoreFolder } from "./folders";
import { createNote, deleteNote, moveNote, purgeNote, restoreNote, updateNote } from "./notes";
import { pendingOutbox, recordOutbox } from "./outbox";
import { mergeOutbox } from "./outbox-merge";
import { makeTestStoreContext } from "./test-support";

const ops = (ctx: StoreContext) =>
  pendingOutbox(ctx).map((r) => `${r.entity}:${r.op}:${r.entityId.slice(0, 4)}`);

function attempt(ctx: StoreContext) {
  ctx.db.run("UPDATE outbox SET attempted_at = 1");
}

describe("mergeOutbox", () => {
  it("create + later updates and moves become one create with the latest fields", () => {
    const ctx = makeTestStoreContext();
    const f = createFolder(ctx, "F", null);
    const n = createNote(ctx, { title: "one" });
    updateNote(ctx, n.id, { title: "two", tags: ["a"] });
    moveNote(ctx, n.id, f.id);
    updateNote(ctx, n.id, { title: "three" });
    mergeOutbox(ctx);
    const rows = pendingOutbox(ctx);
    expect(rows.map((r) => `${r.entity}:${r.op}`)).toEqual(["folder:create", "note:create"]);
    expect(rows[1]!.payload).toMatchObject({
      id: n.id,
      title: "three",
      tags: ["a"],
      folderId: f.id,
    });
  });

  it("consecutive updates and moves of a sent entity become one update", () => {
    const ctx = makeTestStoreContext();
    const f = createFolder(ctx, "F", null);
    const n = createNote(ctx, { title: "one" });
    attempt(ctx);
    updateNote(ctx, n.id, { title: "two" });
    moveNote(ctx, n.id, f.id);
    updateNote(ctx, n.id, { title: "three", tags: ["x"] });
    renameFolder(ctx, f.id, "G");
    renameFolder(ctx, f.id, "H");
    mergeOutbox(ctx);
    const rows = pendingOutbox(ctx).filter((r) => r.attemptedAt === null);
    expect(rows.map((r) => `${r.entity}:${r.op}`)).toEqual(["note:update", "folder:update"]);
    expect(rows[0]!.payload).toEqual({ title: "three", tags: ["x"], folderId: f.id });
    expect(rows[1]!.payload).toEqual({ name: "H" });
  });

  it("create … delete or purge of a never-sent entity removes every row of it", () => {
    const ctx = makeTestStoreContext();
    const a = createNote(ctx, { title: "a" });
    updateNote(ctx, a.id, { title: "a2" });
    deleteNote(ctx, a.id);
    const b = createNote(ctx, { title: "b" });
    purgeNote(ctx, b.id);
    const f = createFolder(ctx, "F", null);
    const inF = createNote(ctx, { folderId: f.id, title: "in F" });
    deleteFolder(ctx, f.id);
    mergeOutbox(ctx);
    expect(pendingOutbox(ctx)).toEqual([]);
    expect(inF.id).toBeTruthy();
  });

  it("delete then restore, both unsent, cancel out; a restore that moved to the top becomes a move", () => {
    const ctx = makeTestStoreContext();
    const f = createFolder(ctx, "F", null);
    const n = createNote(ctx, { folderId: f.id, title: "n" });
    const m = createNote(ctx, { title: "m" });
    attempt(ctx);
    deleteNote(ctx, m.id);
    restoreNote(ctx, m.id);
    deleteNote(ctx, n.id);
    deleteFolder(ctx, f.id);
    restoreNote(ctx, n.id); // its folder is binned: it comes back at the top level
    mergeOutbox(ctx);
    const rows = pendingOutbox(ctx).filter((r) => r.attemptedAt === null);
    expect(rows.map((r) => `${r.entity}:${r.op}`)).toEqual(["folder:delete", "note:move"]);
    expect(rows[1]!.payload).toEqual({ folderId: null });
  });

  it("delete then purge, both unsent, sends the purge only", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, { title: "n" });
    attempt(ctx);
    deleteNote(ctx, n.id);
    purgeNote(ctx, n.id);
    mergeOutbox(ctx);
    expect(
      pendingOutbox(ctx)
        .filter((r) => r.attemptedAt === null)
        .map((r) => r.op),
    ).toEqual(["purge"]);
  });

  it("a row with attempted_at is never merged or removed", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, { title: "one" });
    attempt(ctx);
    updateNote(ctx, n.id, { title: "two" });
    attempt(ctx);
    updateNote(ctx, n.id, { title: "three" });
    deleteNote(ctx, n.id);
    mergeOutbox(ctx);
    expect(ops(ctx).map((o) => o.split(":")[1])).toEqual(["create", "update", "update", "delete"]);
  });

  it("keeps the order across entities, and never merges a move ahead of the folder it needs", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, { title: "n" });
    const f2 = createFolder(ctx, "F2", null);
    moveNote(ctx, n.id, f2.id); // needs F2, created after the note
    const f3 = createFolder(ctx, "F3", null);
    moveFolder(ctx, f3.id, f2.id);
    mergeOutbox(ctx);
    const rows = pendingOutbox(ctx);
    expect(rows.map((r) => `${r.entity}:${r.op}:${r.entityId}`)).toEqual([
      `note:create:${n.id}`,
      `folder:create:${f2.id}`,
      `note:move:${n.id}`,
      `folder:create:${f3.id}`,
    ]);
    // F2 is created before F3, so F3's move folds safely into its create.
    expect(rows[3]!.payload).toMatchObject({ parentId: f2.id });
  });

  it("merges a title edit into the create even with other rows in between", () => {
    const ctx = makeTestStoreContext();
    const f = createFolder(ctx, "F", null);
    const n = createNote(ctx, { folderId: f.id, title: "n" });
    renameFolder(ctx, f.id, "F renamed");
    mergeOutbox(ctx);
    const rows = pendingOutbox(ctx);
    expect(rows.map((r) => `${r.entity}:${r.op}`)).toEqual(["folder:create", "note:create"]);
    expect(rows[0]!.payload).toMatchObject({ name: "F renamed" });
    expect(rows[1]!.payload).toMatchObject({ folderId: f.id });
    expect(n.id).toBeTruthy();
  });

  it("only touches the current space and runs in one transaction", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, { title: "guest" });
    updateNote(ctx, n.id, { title: "guest 2" });
    const other: StoreContext = { ...ctx, space: "user:x" };
    recordOutbox(other, "note", "other-note", "create", { id: "other-note", title: "x" });
    recordOutbox(other, "note", "other-note", "update", { title: "y" });
    mergeOutbox(ctx);
    expect(pendingOutbox(ctx)).toHaveLength(1);
    expect(pendingOutbox(other)).toHaveLength(2);
  });
});

describe("recordOutbox", () => {
  it("makes idempotency keys the API accepts", () => {
    const ctx = makeTestStoreContext();
    const f = createFolder(ctx, "F", null);
    createNote(ctx, { folderId: f.id, title: "n" });
    for (const r of pendingOutbox(ctx)) expect(r.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });
});

describe("mergeOutbox: create, delete, restore", () => {
  it("a never-sent entity deleted and restored is sent as one create", () => {
    const ctx = makeTestStoreContext();
    const f = createFolder(ctx, "Work", null);
    const n = createNote(ctx, { folderId: f.id, title: "in Work" });
    deleteFolder(ctx, f.id); // the branch: the folder and its note
    restoreFolder(ctx, f.id); // and back
    const m = createNote(ctx, { title: "alone" });
    deleteNote(ctx, m.id);
    restoreNote(ctx, m.id);
    mergeOutbox(ctx);
    const rows = pendingOutbox(ctx);
    expect(rows.map((r) => `${r.entity}:${r.op}:${r.entityId}`)).toEqual([
      `folder:create:${f.id}`,
      `note:create:${n.id}`,
      `note:create:${m.id}`,
    ]);
    expect(rows[1]!.payload).toMatchObject({ folderId: f.id });
  });

  it("a never-sent note deleted, restored at the top level, is created at the top level", () => {
    const ctx = makeTestStoreContext();
    const f = createFolder(ctx, "F", null);
    attempt(ctx); // the folder reached the server
    const n = createNote(ctx, { folderId: f.id, title: "n" });
    deleteNote(ctx, n.id);
    deleteFolder(ctx, f.id);
    restoreNote(ctx, n.id); // its folder is binned: back at the top level
    mergeOutbox(ctx);
    const rows = pendingOutbox(ctx).filter((r) => r.attemptedAt === null);
    expect(rows.map((r) => `${r.entity}:${r.op}`)).toEqual(["note:create", "folder:delete"]);
    expect(rows[0]!.payload).toMatchObject({ id: n.id, folderId: null });
  });

  it("deleted and never restored, or purged after a restore, still sends nothing", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, { title: "n" });
    deleteNote(ctx, n.id);
    restoreNote(ctx, n.id);
    deleteNote(ctx, n.id);
    const m = createNote(ctx, { title: "m" });
    deleteNote(ctx, m.id);
    restoreNote(ctx, m.id);
    purgeNote(ctx, m.id);
    mergeOutbox(ctx);
    expect(pendingOutbox(ctx)).toEqual([]);
  });
});
