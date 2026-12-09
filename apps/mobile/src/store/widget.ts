/**
 * Notes pinned to the home-screen widget (P10), on this device. Rows go with their note (ON DELETE
 * CASCADE). Notes locked on this device (P11) never reach the widget.
 */
import type { StoreContext } from "./context";

export function pinToWidget(ctx: StoreContext, noteId: string, pinned: boolean): void {
  if (pinned) {
    ctx.db.run(
      `INSERT INTO widget_notes (note_id, space, pinned_at) VALUES (?, ?, ?)
       ON CONFLICT (note_id) DO NOTHING`,
      noteId,
      ctx.space,
      ctx.now(),
    );
  } else {
    ctx.db.run("DELETE FROM widget_notes WHERE note_id = ? AND space = ?", noteId, ctx.space);
  }
}

export function isPinnedToWidget(ctx: StoreContext, noteId: string): boolean {
  return (
    ctx.db.get<{ n: number }>(
      "SELECT count(*) AS n FROM widget_notes WHERE note_id = ? AND space = ?",
      noteId,
      ctx.space,
    )?.n === 1
  );
}

/**
 * The notes the widget shows: the pinned live notes (oldest pin first); with none pinned, the most
 * recently edited live notes (the caller keeps those with open to-dos). At most 10 candidates.
 */
export function widgetNotes(ctx: StoreContext): { id: string; title: string; pinned: boolean }[] {
  const pinned = ctx.db.all<{ id: string; title: string }>(
    `SELECT n.id, n.title FROM widget_notes w JOIN notes n ON n.id = w.note_id
     WHERE w.space = ? AND n.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM note_prefs p WHERE p.note_id = n.id AND p.locked = 1)
     ORDER BY w.pinned_at LIMIT 10`,
    ctx.space,
  );
  if (pinned.length > 0) return pinned.map((n) => ({ ...n, pinned: true }));
  return ctx.db
    .all<{ id: string; title: string }>(
      `SELECT id, title FROM notes n WHERE space = ? AND deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM note_prefs p WHERE p.note_id = n.id AND p.locked = 1)
       ORDER BY updated_at DESC LIMIT 10`,
      ctx.space,
    )
    .map((n) => ({ ...n, pinned: false }));
}
