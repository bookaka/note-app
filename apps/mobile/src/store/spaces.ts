/**
 * Spaces: every row belongs to one. "guest" holds what was made before signing in; each signed-in
 * account has its own space (its user id). The store shows one space at a time (StoreContext.space).
 * Adopting moves the guest space into an account after the user agrees; wiping removes everything
 * of a space from this device (sign-out, a session ended elsewhere). Both run in one transaction.
 */
import type { Db } from "./db";

export const GUEST_SPACE = "guest";

export interface SpaceCounts {
  notes: number;
  folders: number;
}

function count(db: Db, sql: string, ...params: string[]): number {
  return db.get<{ n: number }>(sql, ...params)?.n ?? 0;
}

/** How many notes (trash included) and folders a space holds on this device. */
export function spaceCounts(db: Db, space: string): SpaceCounts {
  return {
    notes: count(db, "SELECT count(*) AS n FROM notes WHERE space = ?", space),
    folders: count(db, "SELECT count(*) AS n FROM folders WHERE space = ?", space),
  };
}

/** Moves every guest row (notes, folders, outbox rows) into `space`; returns the notes moved. */
export function adoptGuest(db: Db, space: string): number {
  if (space === GUEST_SPACE) return 0;
  return db.tx(() => {
    const moved = db.run("UPDATE notes SET space = ? WHERE space = ?", space, GUEST_SPACE).changes;
    db.run("UPDATE folders SET space = ? WHERE space = ?", space, GUEST_SPACE);
    db.run("UPDATE outbox SET space = ? WHERE space = ?", space, GUEST_SPACE);
    db.run("UPDATE doc_queue SET space = ? WHERE space = ?", space, GUEST_SPACE);
    db.run("UPDATE attachments SET space = ? WHERE space = ?", space, GUEST_SPACE);
    db.run("UPDATE reminders SET space = ? WHERE space = ?", space, GUEST_SPACE);
    db.run("UPDATE widget_notes SET space = ? WHERE space = ?", space, GUEST_SPACE);
    db.run("UPDATE note_prefs SET space = ? WHERE space = ?", space, GUEST_SPACE);
    db.run("UPDATE templates SET space = ? WHERE space = ?", space, GUEST_SPACE);
    db.run("UPDATE pins SET space = ? WHERE space = ?", space, GUEST_SPACE);
    db.run("UPDATE note_parents SET space = ? WHERE space = ?", space, GUEST_SPACE);
    db.run("UPDATE item_styles SET space = ? WHERE space = ?", space, GUEST_SPACE);
    db.run("UPDATE tasks SET space = ? WHERE space = ?", space, GUEST_SPACE);
    db.run("UPDATE OR IGNORE task_done SET space = ? WHERE space = ?", space, GUEST_SPACE);
    // Guest items become the account's and are sent with it (an item already queued wins).
    db.run(
      "INSERT OR IGNORE INTO item_outbox (space, kind, id, rev) SELECT ?, kind, id, rev FROM item_outbox WHERE space = ?",
      space,
      GUEST_SPACE,
    );
    db.run("DELETE FROM item_outbox WHERE space = ?", GUEST_SPACE);
    return moved;
  });
}

/** Removes everything of `space` from this device: notes with their bodies, text and search rows,
 * folders, outbox, the doc queue, warnings and the sync cursor. */
export function wipeSpace(db: Db, space: string): void {
  db.tx(() => {
    db.run("DELETE FROM search WHERE note_id IN (SELECT id FROM notes WHERE space = ?)", space);
    db.run("DELETE FROM doc_queue WHERE space = ?", space);
    db.run("DELETE FROM sync_warnings WHERE space = ?", space);
    db.run("DELETE FROM outbox WHERE space = ?", space);
    db.run("DELETE FROM sync_state WHERE space = ?", space);
    db.run("DELETE FROM remote_parents WHERE space = ?", space);
    // note_bodies and note_text go with their notes (ON DELETE CASCADE); notes before folders.
    db.run("DELETE FROM notes WHERE space = ?", space);
    db.run("DELETE FROM folders WHERE space = ?", space);
    db.run("DELETE FROM templates WHERE space = ?", space);
    db.run("DELETE FROM reminders WHERE space = ?", space);
    db.run("DELETE FROM pins WHERE space = ?", space);
    db.run("DELETE FROM note_parents WHERE space = ?", space);
    db.run("DELETE FROM item_styles WHERE space = ?", space);
    db.run("DELETE FROM task_places WHERE space = ?", space);
    db.run("DELETE FROM places WHERE space = ?", space);
    db.run("DELETE FROM tasks WHERE space = ?", space);
    db.run("DELETE FROM task_done WHERE space = ?", space);
    db.run("DELETE FROM item_outbox WHERE space = ?", space);
    db.run("DELETE FROM item_sync WHERE space = ?", space);
  });
}

/** Changes of `space` the server has not been told yet: outbox rows plus pending body rows. */
export function unsentCount(db: Db, space: string): number {
  return (
    count(db, "SELECT count(*) AS n FROM outbox WHERE space = ?", space) +
    count(
      db,
      `SELECT count(*) AS n FROM note_bodies b JOIN notes n ON n.id = b.note_id
       WHERE n.space = ? AND b.pending = 1`,
      space,
    )
  );
}
