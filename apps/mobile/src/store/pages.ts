/**
 * Sub-pages: a note can sit under another note, to any depth (like a Notion page inside a page).
 * The link is the person's own and follows them between devices as an item of kind "page" (the
 * child note's id, naming its parent). Notes themselves are not changed.
 */
import type { StoreContext } from "./context";
import { recordItem, reaches } from "./items";
import { NoteNotFoundError } from "./notes";

export class PageCycleError extends Error {
  constructor() {
    super("a note cannot be nested under itself or under one of its own sub-pages");
    this.name = "PageCycleError";
  }
}

function live(ctx: StoreContext, id: string): { title: string } {
  const n = ctx.db.get<{ title: string; deleted_at: number | null }>(
    "SELECT title, deleted_at FROM notes WHERE id = ? AND space = ?",
    id,
    ctx.space,
  );
  if (!n || n.deleted_at !== null) throw new NoteNotFoundError();
  return n;
}

export function parentOf(ctx: StoreContext, noteId: string): string | null {
  return (
    ctx.db.get<{ parent_id: string }>(
      "SELECT parent_id FROM note_parents WHERE note_id = ? AND space = ?",
      noteId,
      ctx.space,
    )?.parent_id ?? null
  );
}

/** Nests a note under `parentId`, or back at the top level with null. */
export function setParent(ctx: StoreContext, noteId: string, parentId: string | null): void {
  ctx.db.tx(() => {
    live(ctx, noteId);
    if (parentId !== null) {
      live(ctx, parentId);
      if (reaches(ctx, parentId, noteId)) throw new PageCycleError();
      ctx.db.run(
        `INSERT INTO note_parents (space, note_id, parent_id) VALUES (?, ?, ?)
         ON CONFLICT (space, note_id) DO UPDATE SET parent_id = excluded.parent_id`,
        ctx.space,
        noteId,
        parentId,
      );
    } else {
      ctx.db.run("DELETE FROM note_parents WHERE note_id = ? AND space = ?", noteId, ctx.space);
    }
    recordItem(ctx, "page", noteId);
  });
}

/** The live notes above this one, from the top down to its parent. */
export function ancestorsOf(ctx: StoreContext, noteId: string): { id: string; title: string }[] {
  const out: { id: string; title: string }[] = [];
  let cur = parentOf(ctx, noteId);
  for (let i = 0; i < 100 && cur !== null; i++) {
    const n = ctx.db.get<{ id: string; title: string; deleted_at: number | null }>(
      "SELECT id, title, deleted_at FROM notes WHERE id = ? AND space = ?",
      cur,
      ctx.space,
    );
    if (!n || n.deleted_at !== null) break; // above a deleted note it is no longer nested
    out.unshift({ id: n.id, title: n.title });
    cur = parentOf(ctx, n.id);
  }
  return out;
}
