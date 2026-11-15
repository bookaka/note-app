/**
 * Note bodies: the Yjs updates the editor produced, stored as they came (pending = 1 until P3a-app
 * sends them). Appending also stores the body's plain text and refreshes the search row, in one
 * transaction. A note keeps at most about 100 rows: past that, its rows are merged into one.
 */
import * as Y from "yjs";
import type { StoreContext } from "./context";
import { NoteNotFoundError } from "./notes";
import { indexNote } from "./search-index";

const MAX_BODY_ROWS = 100;

export function loadBody(ctx: StoreContext, noteId: string): Uint8Array[] {
  return ctx.db
    .all<{ data: Uint8Array }>("SELECT data FROM note_bodies WHERE note_id = ? ORDER BY id", noteId)
    .map((r) => new Uint8Array(r.data));
}

export function appendBody(
  ctx: StoreContext,
  noteId: string,
  update: Uint8Array,
  text: string,
): void {
  ctx.db.tx(() => {
    const note = ctx.db.get<{ deleted_at: number | null }>(
      "SELECT deleted_at FROM notes WHERE id = ? AND space = ?",
      noteId,
      ctx.space,
    );
    if (!note || note.deleted_at !== null) throw new NoteNotFoundError();
    ctx.db.run("INSERT INTO note_bodies (note_id, data, pending) VALUES (?, ?, 1)", noteId, update);
    ctx.db.run(
      "INSERT INTO note_text (note_id, text) VALUES (?, ?) ON CONFLICT (note_id) DO UPDATE SET text = excluded.text",
      noteId,
      text,
    );
    ctx.db.run("UPDATE notes SET updated_at = ? WHERE id = ?", ctx.now(), noteId);
    indexNote(ctx, noteId);
    const rows = ctx.db.get<{ c: number }>(
      "SELECT count(*) AS c FROM note_bodies WHERE note_id = ?",
      noteId,
    );
    if ((rows?.c ?? 0) > MAX_BODY_ROWS) compactBody(ctx, noteId);
  });
}

/** Merges all of the note's rows into one (pending if any merged row was). */
export function compactBody(ctx: StoreContext, noteId: string): void {
  ctx.db.tx(() => {
    const rows = ctx.db.all<{ data: Uint8Array; pending: number }>(
      "SELECT data, pending FROM note_bodies WHERE note_id = ? ORDER BY id",
      noteId,
    );
    if (rows.length < 2) return;
    const merged = Y.mergeUpdates(rows.map((r) => new Uint8Array(r.data)));
    const pending = rows.some((r) => r.pending === 1) ? 1 : 0;
    ctx.db.run("DELETE FROM note_bodies WHERE note_id = ?", noteId);
    ctx.db.run(
      "INSERT INTO note_bodies (note_id, data, pending) VALUES (?, ?, ?)",
      noteId,
      merged,
      pending,
    );
  });
}
