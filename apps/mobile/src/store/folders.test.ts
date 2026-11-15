import { describe, expect, it } from "vitest";
import { RESTORE_WINDOW_MS } from "./context";
import {
  FolderCycleError,
  FolderInTrashError,
  FolderNotFoundError,
  createFolder,
  deleteFolder,
  folderBranch,
  folderTree,
  moveFolder,
  purgeFolder,
  renameFolder,
  restoreFolder,
} from "./folders";
import { pendingOutbox } from "./outbox";
import { faultyDb, insertTestNote, makeTestStoreContext, snapshot } from "./test-support";

function clock(start = 1_700_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

type Row = {
  id: string;
  deleted_at: number | null;
  purge_after: number | null;
  deleted_with: string | null;
};

describe("folders", () => {
  it("builds the tree in Vietnamese name order with direct note counts", () => {
    const ctx = makeTestStoreContext();
    const work = createFolder(ctx, "Công việc", null);
    const b = createFolder(ctx, "B dự án", work.id);
    const a = createFolder(ctx, "Ă họp", work.id);
    createFolder(ctx, "Cá nhân", null);
    insertTestNote(ctx, { folderId: a.id });
    insertTestNote(ctx, { folderId: a.id });
    insertTestNote(ctx, { folderId: a.id, deletedAt: 5 });
    const tree = folderTree(ctx);
    expect(tree.map((f) => f.name)).toEqual(["Cá nhân", "Công việc"]);
    expect(tree[1]?.children.map((f) => f.name)).toEqual(["Ă họp", "B dự án"]);
    expect(tree[1]?.children[0]?.noteCount).toBe(2);
    expect(tree[1]?.children[1]?.id).toBe(b.id);
  });

  it("refuses a parent that is missing or in the trash", () => {
    const ctx = makeTestStoreContext();
    expect(() => createFolder(ctx, "x", "nope")).toThrow(FolderNotFoundError);
    const f = createFolder(ctx, "f", null);
    deleteFolder(ctx, f.id);
    expect(() => createFolder(ctx, "x", f.id)).toThrow(FolderInTrashError);
  });

  it("rename writes one outbox update and changes updated_at", () => {
    const c = clock();
    const ctx = makeTestStoreContext(c.now);
    const f = createFolder(ctx, "Old", null);
    c.advance(1000);
    const before = pendingOutbox(ctx).length;
    const renamed = renameFolder(ctx, f.id, "  New  ");
    expect(renamed.name).toBe("New");
    expect(renamed.updatedAt).toBe(f.updatedAt + 1000);
    const rows = pendingOutbox(ctx).slice(before);
    expect(rows.map((r) => [r.entity, r.entityId, r.op])).toEqual([["folder", f.id, "update"]]);
  });

  it("refuses to move a folder into its own branch or into the trash", () => {
    const ctx = makeTestStoreContext();
    const top = createFolder(ctx, "top", null);
    const child = createFolder(ctx, "child", top.id);
    const grandchild = createFolder(ctx, "grandchild", child.id);
    const binned = createFolder(ctx, "binned", null);
    deleteFolder(ctx, binned.id);
    const before = snapshot(ctx.db);
    expect(() => moveFolder(ctx, top.id, grandchild.id)).toThrow(FolderCycleError);
    expect(() => moveFolder(ctx, top.id, top.id)).toThrow(FolderCycleError);
    expect(() => moveFolder(ctx, top.id, binned.id)).toThrow(FolderInTrashError);
    expect(snapshot(ctx.db)).toBe(before);
    const moved = moveFolder(ctx, grandchild.id, null);
    expect(moved.parentId).toBeNull();
    expect(pendingOutbox(ctx).at(-1)?.op).toBe("move");
  });

  it("delete trashes the whole branch and writes a row for each folder and note", () => {
    const c = clock();
    const ctx = makeTestStoreContext(c.now);
    const top = createFolder(ctx, "top", null);
    const sub = createFolder(ctx, "sub", top.id);
    const n1 = insertTestNote(ctx, { folderId: top.id });
    const n2 = insertTestNote(ctx, { folderId: sub.id });
    const loneNote = insertTestNote(ctx, { folderId: sub.id, deletedAt: c.now() - 1000 });
    c.advance(5000);
    const before = pendingOutbox(ctx).length;
    deleteFolder(ctx, top.id);
    const now = c.now();
    const folders = ctx.db.all<Row>(
      "SELECT id, deleted_at, purge_after, deleted_with FROM folders",
    );
    for (const f of folders) {
      expect(f).toMatchObject({
        deleted_at: now,
        purge_after: now + RESTORE_WINDOW_MS,
        deleted_with: top.id,
      });
    }
    const notes = ctx.db.all<Row>("SELECT id, deleted_at, deleted_with FROM notes ORDER BY id");
    expect(notes.find((n) => n.id === n1)?.deleted_with).toBe(top.id);
    expect(notes.find((n) => n.id === n2)?.deleted_with).toBe(top.id);
    expect(notes.find((n) => n.id === loneNote)?.deleted_with).toBeNull();
    const rows = pendingOutbox(ctx).slice(before);
    expect(rows.every((r) => r.op === "delete")).toBe(true);
    expect(rows.map((r) => r.entityId).sort()).toEqual([top.id, sub.id, n1, n2].sort());
    expect(folderTree(ctx)).toEqual([]);
  });

  it("restore brings back exactly the branch and puts it at the top when its parent is binned", () => {
    const ctx = makeTestStoreContext();
    const outer = createFolder(ctx, "outer", null);
    const top = createFolder(ctx, "top", outer.id);
    const sub = createFolder(ctx, "sub", top.id);
    const n1 = insertTestNote(ctx, { folderId: sub.id });
    const lone = insertTestNote(ctx, { folderId: sub.id, deletedAt: 1 });
    deleteFolder(ctx, top.id);
    deleteFolder(ctx, outer.id);
    const before = pendingOutbox(ctx).length;
    restoreFolder(ctx, top.id);
    const tree = folderTree(ctx);
    expect(tree.map((f) => f.id)).toEqual([top.id]);
    expect(tree[0]?.parentId).toBeNull();
    expect(tree[0]?.children.map((f) => f.id)).toEqual([sub.id]);
    const alive = ctx.db.all<{ id: string }>("SELECT id FROM notes WHERE deleted_at IS NULL");
    expect(alive.map((n) => n.id)).toEqual([n1]);
    expect(
      ctx.db.get<Row>("SELECT deleted_with FROM notes WHERE id = ?", lone)?.deleted_with,
    ).toBeNull();
    const rows = pendingOutbox(ctx).slice(before);
    expect(rows.every((r) => r.op === "restore")).toBe(true);
    expect(rows.map((r) => r.entityId).sort()).toEqual([top.id, sub.id, n1].sort());
  });

  it("purge removes the branch for good and keeps items binned on their own", () => {
    const ctx = makeTestStoreContext();
    const top = createFolder(ctx, "top", null);
    const sub = createFolder(ctx, "sub", top.id);
    const n1 = insertTestNote(ctx, { folderId: sub.id });
    const lone = insertTestNote(ctx, { folderId: sub.id, deletedAt: 1 });
    ctx.db.run("INSERT INTO note_bodies (note_id, data) VALUES (?, ?)", n1, new Uint8Array([0, 0]));
    deleteFolder(ctx, top.id);
    const before = pendingOutbox(ctx).length;
    purgeFolder(ctx, top.id);
    expect(ctx.db.all("SELECT id FROM folders")).toEqual([]);
    expect(ctx.db.all<{ id: string }>("SELECT id FROM notes").map((n) => n.id)).toEqual([lone]);
    expect(
      ctx.db.get<{ folder_id: string | null }>("SELECT folder_id FROM notes")?.folder_id,
    ).toBeNull();
    expect(ctx.db.all("SELECT id FROM note_bodies")).toEqual([]);
    const rows = pendingOutbox(ctx).slice(before);
    expect(rows.every((r) => r.op === "purge")).toBe(true);
    expect(rows.map((r) => r.entityId).sort()).toEqual([top.id, sub.id, n1].sort());
  });

  it("folderBranch lists a folder and every descendant", () => {
    const ctx = makeTestStoreContext();
    const a = createFolder(ctx, "a", null);
    const b = createFolder(ctx, "b", a.id);
    const c = createFolder(ctx, "c", b.id);
    createFolder(ctx, "other", null);
    expect(folderBranch(ctx, a.id).sort()).toEqual([a.id, b.id, c.id].sort());
  });

  it("every folder write is all or nothing", () => {
    for (const write of ["create", "rename", "move", "delete", "restore", "purge"] as const) {
      for (let n = 1; n <= 8; n++) {
        const base = makeTestStoreContext();
        const top = createFolder(base, "top", null);
        const sub = createFolder(base, "sub", top.id);
        insertTestNote(base, { folderId: sub.id });
        const other = createFolder(base, "other", null);
        if (write === "restore" || write === "purge") deleteFolder(base, top.id);
        const before = snapshot(base.db);
        const ctx = { ...base, db: faultyDb(base.db, n) };
        try {
          if (write === "create") createFolder(ctx, "new", top.id);
          if (write === "rename") renameFolder(ctx, top.id, "x");
          if (write === "move") moveFolder(ctx, top.id, other.id);
          if (write === "delete") deleteFolder(ctx, top.id);
          if (write === "restore") restoreFolder(ctx, top.id);
          if (write === "purge") purgeFolder(ctx, top.id);
        } catch (e) {
          expect((e as Error).message, `${write} at ${n}`).toBe("injected fault");
          expect(snapshot(base.db), `${write} failed at statement ${n}`).toBe(before);
        }
      }
    }
  });

  it("unknown folders are refused", () => {
    const ctx = makeTestStoreContext();
    expect(() => renameFolder(ctx, "nope", "x")).toThrow(FolderNotFoundError);
    expect(() => deleteFolder(ctx, "nope")).toThrow(FolderNotFoundError);
  });
});
