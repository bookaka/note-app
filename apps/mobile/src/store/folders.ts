/**
 * The folder tree. Folders are records of their own (id, parent, name), so renaming or moving a
 * branch is one change. Deleting a folder trashes its whole branch (subfolders and notes), marking
 * every row with `deleted_with` = the folder's id; restoring brings back exactly those rows.
 * Items that were already in the trash on their own keep their own state.
 */
import { RESTORE_WINDOW_MS, type StoreContext } from "./context";
import { recordOutbox } from "./outbox";
import { cleanName, compareNames } from "./text";

export class FolderNotFoundError extends Error {
  constructor() {
    super("folder not found");
    this.name = "FolderNotFoundError";
  }
}

export class FolderCycleError extends Error {
  constructor() {
    super("a folder cannot be moved into itself or its own subfolder");
    this.name = "FolderCycleError";
  }
}

export class FolderInTrashError extends Error {
  constructor() {
    super("the folder is in the trash");
    this.name = "FolderInTrashError";
  }
}

export interface Folder {
  id: string;
  parentId: string | null;
  name: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface FolderNode extends Folder {
  children: FolderNode[];
  /** Live notes directly inside this folder. */
  noteCount: number;
}

interface FolderRow {
  id: string;
  parent_id: string | null;
  name: string;
  version: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  deleted_with: string | null;
}

function toFolder(r: FolderRow): Folder {
  return {
    id: r.id,
    parentId: r.parent_id,
    name: r.name,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at,
  };
}

function row(ctx: StoreContext, id: string): FolderRow | undefined {
  return ctx.db.get<FolderRow>("SELECT * FROM folders WHERE id = ? AND space = ?", id, ctx.space);
}

/** The folder, which must exist and not be in the trash. */
export function liveFolder(ctx: StoreContext, id: string): FolderRow {
  const f = row(ctx, id);
  if (!f) throw new FolderNotFoundError();
  if (f.deleted_at !== null) throw new FolderInTrashError();
  return f;
}

export function getFolder(ctx: StoreContext, id: string): Folder | undefined {
  const f = row(ctx, id);
  return f ? toFolder(f) : undefined;
}

export function createFolder(ctx: StoreContext, name: string, parentId: string | null): Folder {
  const clean = cleanName(name);
  return ctx.db.tx(() => {
    if (parentId !== null) liveFolder(ctx, parentId);
    const id = ctx.newId();
    const t = ctx.now();
    ctx.db.run(
      `INSERT INTO folders (id, space, parent_id, name, version, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)`,
      id,
      ctx.space,
      parentId,
      clean,
      t,
      t,
    );
    recordOutbox(ctx, "folder", id, "create", { id, parentId, name: clean });
    return toFolder(row(ctx, id) as FolderRow);
  });
}

export function renameFolder(ctx: StoreContext, id: string, name: string): Folder {
  const clean = cleanName(name);
  return ctx.db.tx(() => {
    liveFolder(ctx, id);
    ctx.db.run("UPDATE folders SET name = ?, updated_at = ? WHERE id = ?", clean, ctx.now(), id);
    recordOutbox(ctx, "folder", id, "update", { name: clean });
    return toFolder(row(ctx, id) as FolderRow);
  });
}

/** The folder and every descendant (in any state). */
export function folderBranch(ctx: StoreContext, id: string): string[] {
  return ctx.db
    .all<{ id: string }>(
      `WITH RECURSIVE b(id) AS (
         SELECT id FROM folders WHERE id = ? AND space = ?
         UNION SELECT f.id FROM folders f JOIN b ON f.parent_id = b.id
       ) SELECT id FROM b`,
      id,
      ctx.space,
    )
    .map((r) => r.id);
}

export function moveFolder(ctx: StoreContext, id: string, parentId: string | null): Folder {
  return ctx.db.tx(() => {
    liveFolder(ctx, id);
    if (parentId !== null) {
      if (folderBranch(ctx, id).includes(parentId)) throw new FolderCycleError();
      liveFolder(ctx, parentId);
    }
    ctx.db.run(
      "UPDATE folders SET parent_id = ?, updated_at = ? WHERE id = ?",
      parentId,
      ctx.now(),
      id,
    );
    recordOutbox(ctx, "folder", id, "move", { parentId });
    return toFolder(row(ctx, id) as FolderRow);
  });
}

export function folderTree(ctx: StoreContext): FolderNode[] {
  const folders = ctx.db.all<FolderRow>(
    "SELECT * FROM folders WHERE space = ? AND deleted_at IS NULL",
    ctx.space,
  );
  const counts = new Map(
    ctx.db
      .all<{ folder_id: string; n: number }>(
        `SELECT folder_id, count(*) AS n FROM notes
         WHERE space = ? AND deleted_at IS NULL AND folder_id IS NOT NULL GROUP BY folder_id`,
        ctx.space,
      )
      .map((r) => [r.folder_id, r.n]),
  );
  const nodes = new Map<string, FolderNode>(
    folders.map((f) => [f.id, { ...toFolder(f), children: [], noteCount: counts.get(f.id) ?? 0 }]),
  );
  const roots: FolderNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId === null ? undefined : nodes.get(node.parentId);
    (parent ? parent.children : roots).push(node);
  }
  const sort = (list: FolderNode[]) => {
    list.sort((a, b) => compareNames(a.name, b.name));
    for (const n of list) sort(n.children);
  };
  sort(roots);
  return roots;
}

function placeholders(n: number): string {
  return Array.from({ length: n }, () => "?").join(", ");
}

/** Trashes the folder's branch: every live subfolder and live note in it. */
export function deleteFolder(ctx: StoreContext, id: string): void {
  ctx.db.tx(() => {
    const f = row(ctx, id);
    if (!f) throw new FolderNotFoundError();
    if (f.deleted_at !== null) return;
    const t = ctx.now();
    const branch = folderBranch(ctx, id);
    const marks = placeholders(branch.length);
    const folders = ctx.db.all<{ id: string }>(
      `SELECT id FROM folders WHERE id IN (${marks}) AND deleted_at IS NULL`,
      ...branch,
    );
    const notes = ctx.db.all<{ id: string }>(
      `SELECT id FROM notes WHERE folder_id IN (${marks}) AND deleted_at IS NULL`,
      ...branch,
    );
    for (const table of ["folders", "notes"] as const) {
      const ids = (table === "folders" ? folders : notes).map((r) => r.id);
      if (ids.length === 0) continue;
      ctx.db.run(
        `UPDATE ${table} SET deleted_at = ?, purge_after = ?, deleted_with = ?, updated_at = ?
         WHERE id IN (${placeholders(ids.length)})`,
        t,
        t + RESTORE_WINDOW_MS,
        id,
        t,
        ...ids,
      );
    }
    for (const r of folders) recordOutbox(ctx, "folder", r.id, "delete", { deletedWith: id });
    for (const r of notes) recordOutbox(ctx, "note", r.id, "delete", { deletedWith: id });
  });
}

/** Brings back the branch trashed with this folder; at the top level when its parent is gone. */
export function restoreFolder(ctx: StoreContext, id: string): void {
  ctx.db.tx(() => {
    const f = row(ctx, id);
    if (!f) throw new FolderNotFoundError();
    if (f.deleted_at === null) return;
    const folders = ctx.db.all<{ id: string }>(
      "SELECT id FROM folders WHERE (id = ? OR deleted_with = ?) AND deleted_at IS NOT NULL",
      id,
      id,
    );
    const notes = ctx.db.all<{ id: string }>("SELECT id FROM notes WHERE deleted_with = ?", id);
    const t = ctx.now();
    for (const table of ["folders", "notes"] as const) {
      const ids = (table === "folders" ? folders : notes).map((r) => r.id);
      if (ids.length === 0) continue;
      ctx.db.run(
        `UPDATE ${table} SET deleted_at = NULL, purge_after = NULL, deleted_with = NULL, updated_at = ?
         WHERE id IN (${placeholders(ids.length)})`,
        t,
        ...ids,
      );
    }
    const parent = f.parent_id === null ? undefined : row(ctx, f.parent_id);
    if (f.parent_id !== null && (!parent || parent.deleted_at !== null)) {
      ctx.db.run("UPDATE folders SET parent_id = NULL WHERE id = ?", id);
    }
    for (const r of folders) recordOutbox(ctx, "folder", r.id, "restore", {});
    for (const r of notes) recordOutbox(ctx, "note", r.id, "restore", {});
  });
}

/**
 * Deletes the folder's branch for good (trashing it first if it is live). Items that were in the
 * trash on their own stay there, moved to the top level.
 */
export function purgeFolder(ctx: StoreContext, id: string): void {
  ctx.db.tx(() => {
    const f = row(ctx, id);
    if (!f) throw new FolderNotFoundError();
    if (f.deleted_at === null) deleteFolder(ctx, id);
    const folders = ctx.db
      .all<{ id: string }>("SELECT id FROM folders WHERE id = ? OR deleted_with = ?", id, id)
      .map((r) => r.id);
    const notes = ctx.db
      .all<{ id: string }>("SELECT id FROM notes WHERE deleted_with = ?", id)
      .map((r) => r.id);
    const fMarks = placeholders(folders.length);
    // Survivors (binned on their own) leave the purged folders.
    ctx.db.run(
      `UPDATE notes SET folder_id = NULL WHERE folder_id IN (${fMarks}) AND (deleted_with IS NULL OR deleted_with <> ?)`,
      ...folders,
      id,
    );
    ctx.db.run(
      `UPDATE folders SET parent_id = NULL WHERE parent_id IN (${fMarks}) AND id NOT IN (${fMarks})`,
      ...folders,
      ...folders,
    );
    if (notes.length > 0) {
      const nMarks = placeholders(notes.length);
      ctx.db.run(`DELETE FROM search WHERE note_id IN (${nMarks})`, ...notes);
      ctx.db.run(`DELETE FROM notes WHERE id IN (${nMarks})`, ...notes);
    }
    ctx.db.run(`DELETE FROM folders WHERE id IN (${fMarks})`, ...folders);
    for (const fid of folders) recordOutbox(ctx, "folder", fid, "purge", {});
    for (const nid of notes) recordOutbox(ctx, "note", nid, "purge", {});
  });
}
