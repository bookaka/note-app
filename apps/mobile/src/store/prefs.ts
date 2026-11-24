/**
 * Per-device preferences about notes (P11): pinned to the top of lists, when it was last opened
 * here (the "Recent" list) and locked behind the phone's biometrics. They are about how this person
 * uses this phone, so they are not synced; rows go with their note (ON DELETE CASCADE).
 */
import type { StoreContext } from "./context";
import { recordItem } from "./items";
import { indexNote } from "./search-index";

export interface NotePrefs {
  pinned: boolean;
  locked: boolean;
  openedAt: number | null;
}

function ensure(ctx: StoreContext, noteId: string): void {
  ctx.db.run(
    "INSERT INTO note_prefs (note_id, space) VALUES (?, ?) ON CONFLICT (note_id) DO NOTHING",
    noteId,
    ctx.space,
  );
}

export function notePrefs(ctx: StoreContext, noteId: string): NotePrefs {
  const r = ctx.db.get<{ opened_at: number | null; locked: number }>(
    "SELECT opened_at, locked FROM note_prefs WHERE note_id = ? AND space = ?",
    noteId,
    ctx.space,
  );
  const pin = ctx.db.get<{ n: number }>(
    "SELECT count(*) AS n FROM pins WHERE note_id = ? AND space = ?",
    noteId,
    ctx.space,
  );
  return { pinned: (pin?.n ?? 0) > 0, locked: r?.locked === 1, openedAt: r?.opened_at ?? null };
}

/** Pins follow the person between devices (P12); the lock and "recent" stay on this phone. */
export function setPinned(ctx: StoreContext, noteId: string, pinned: boolean): void {
  ctx.db.tx(() => {
    if (pinned) {
      ctx.db.run(
        `INSERT INTO pins (space, note_id, pinned_at) VALUES (?, ?, ?)
         ON CONFLICT (space, note_id) DO UPDATE SET pinned_at = excluded.pinned_at`,
        ctx.space,
        noteId,
        ctx.now(),
      );
    } else {
      ctx.db.run("DELETE FROM pins WHERE note_id = ? AND space = ?", noteId, ctx.space);
    }
    recordItem(ctx, "pin", noteId);
  });
}

export function setLocked(ctx: StoreContext, noteId: string, locked: boolean): void {
  ctx.db.tx(() => {
    ensure(ctx, noteId);
    ctx.db.run("UPDATE note_prefs SET locked = ? WHERE note_id = ?", locked ? 1 : 0, noteId);
    indexNote(ctx, noteId); // a locked note's text leaves the search index
  });
}

export function markOpened(ctx: StoreContext, noteId: string): void {
  ctx.db.tx(() => {
    ensure(ctx, noteId);
    ctx.db.run("UPDATE note_prefs SET opened_at = ? WHERE note_id = ?", ctx.now(), noteId);
  });
}

/** Ids of the notes opened most recently on this device (live notes only). */
export function recentNoteIds(ctx: StoreContext, limit = 10): string[] {
  return ctx.db
    .all<{ id: string }>(
      `SELECT n.id FROM note_prefs p JOIN notes n ON n.id = p.note_id
       WHERE p.space = ? AND p.opened_at IS NOT NULL AND n.deleted_at IS NULL
       ORDER BY p.opened_at DESC LIMIT ?`,
      ctx.space,
      limit,
    )
    .map((r) => r.id);
}

/** Ids of the locked notes of this space. */
export function lockedNoteIds(ctx: StoreContext): Set<string> {
  return new Set(
    ctx.db
      .all<{ note_id: string }>(
        "SELECT note_id FROM note_prefs WHERE space = ? AND locked = 1",
        ctx.space,
      )
      .map((r) => r.note_id),
  );
}
