/**
 * Reminders about notes (P10), on this device. A row says when to remind and how often; the app
 * turns rows into local notifications (src/reminders.ts reconciles them). Rows go with their note
 * (ON DELETE CASCADE): a note purged, revoked or signed out takes its reminders with it.
 */
import type { StoreContext } from "./context";
import { recordItem } from "./items";

export type Repeat = "none" | "daily" | "weekly";

export interface Reminder {
  id: string;
  noteId: string;
  at: number; // UTC ms of the (first) time
  repeat: Repeat;
}

interface Row {
  id: string;
  note_id: string;
  at: number;
  repeat: Repeat;
}

const toReminder = (r: Row): Reminder => ({
  id: r.id,
  noteId: r.note_id,
  at: r.at,
  repeat: r.repeat,
});

export class ReminderInPastError extends Error {
  constructor() {
    super("reminder: the time has passed");
    this.name = "ReminderInPastError";
  }
}

/** Adds a reminder for a note of this space. A one-off reminder must be in the future. */
export function addReminder(
  ctx: StoreContext,
  r: { noteId: string; at: number; repeat: Repeat },
): Reminder {
  if (r.repeat === "none" && r.at <= ctx.now()) throw new ReminderInPastError();
  const id = ctx.newId();
  ctx.db.tx(() => {
    ctx.db.run(
      "INSERT INTO reminders (id, note_id, space, at, repeat, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      r.noteId,
      ctx.space,
      r.at,
      r.repeat,
      ctx.now(),
    );
    recordItem(ctx, "reminder", id); // synced to the person's other devices (P12)
  });
  return { id, ...r };
}

export function removeReminder(ctx: StoreContext, id: string): void {
  ctx.db.tx(() => {
    if (ctx.db.run("DELETE FROM reminders WHERE id = ? AND space = ?", id, ctx.space).changes > 0) {
      recordItem(ctx, "reminder", id);
    }
  });
}

/** The note's reminders, soonest first. */
export function noteReminders(ctx: StoreContext, noteId: string): Reminder[] {
  return ctx.db
    .all<Row>(
      "SELECT * FROM reminders WHERE note_id = ? AND space = ? ORDER BY at",
      noteId,
      ctx.space,
    )
    .map(toReminder);
}

/**
 * The reminders that should be scheduled now: those of live notes of this space; one-off reminders
 * whose time passed are removed (they already fired or were missed while the phone was off).
 */
export function activeReminders(ctx: StoreContext): (Reminder & { title: string })[] {
  ctx.db.run(
    "DELETE FROM reminders WHERE space = ? AND repeat = 'none' AND at <= ?",
    ctx.space,
    ctx.now(),
  );
  return ctx.db
    .all<Row & { title: string }>(
      `SELECT r.*, n.title FROM reminders r JOIN notes n ON n.id = r.note_id
       WHERE r.space = ? AND n.deleted_at IS NULL ORDER BY r.at`,
      ctx.space,
    )
    .map((r) => ({ ...toReminder(r), title: r.title }));
}
