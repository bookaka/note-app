/**
 * The trash: notes deleted on their own and the top folders of deleted branches (a branch shows as
 * one item). Everything is purged 30 days after its deletion.
 */
import { DAY_MS, type StoreContext } from "./context";
import { purgeFolder } from "./folders";
import { purgeNote } from "./notes";

export interface TrashItem {
  kind: "note" | "folder";
  id: string;
  /** The note's title or the folder's name (may be empty for an untitled note). */
  label: string;
  deletedAt: number;
  daysLeft: number;
  /** For a folder: the notes binned with its branch. */
  noteCount: number;
}

interface TrashRow {
  kind: "note" | "folder";
  id: string;
  label: string;
  deleted_at: number;
  purge_after: number;
  note_count: number;
}

function trashRows(ctx: StoreContext): TrashRow[] {
  return ctx.db.all<TrashRow>(
    `SELECT 'note' AS kind, id, title AS label, deleted_at, purge_after, 0 AS note_count
       FROM notes WHERE space = ? AND deleted_at IS NOT NULL AND deleted_with IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM note_parents p JOIN notes pn ON pn.id = p.parent_id
           WHERE p.note_id = notes.id AND p.space = notes.space AND pn.deleted_at IS NOT NULL
             AND abs(pn.deleted_at - notes.deleted_at) <= 60000)
     UNION ALL
     SELECT 'folder' AS kind, f.id, f.name AS label, f.deleted_at, f.purge_after,
            (SELECT count(*) FROM notes n WHERE n.deleted_with = f.id) AS note_count
       FROM folders f WHERE f.space = ? AND f.deleted_at IS NOT NULL AND f.deleted_with = f.id
     ORDER BY deleted_at DESC, id`,
    ctx.space,
    ctx.space,
  );
}

export function listTrash(ctx: StoreContext): TrashItem[] {
  const now = ctx.now();
  return trashRows(ctx).map((r) => ({
    kind: r.kind,
    id: r.id,
    label: r.label,
    deletedAt: r.deleted_at,
    daysLeft: Math.max(0, Math.ceil((r.purge_after - now) / DAY_MS)),
    noteCount: r.note_count,
  }));
}

/** Purges every trash item whose 30 days have passed; returns how many items. */
export function purgeExpired(ctx: StoreContext): number {
  const now = ctx.now();
  const due = trashRows(ctx).filter((r) => r.purge_after <= now);
  ctx.db.tx(() => {
    for (const item of due) {
      if (item.kind === "note") purgeNote(ctx, item.id);
      else purgeFolder(ctx, item.id);
    }
  });
  return due.length;
}
