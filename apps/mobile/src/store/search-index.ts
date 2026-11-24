/**
 * Keeps a note's search row in step with its title, tags, body text, attachment file names and the
 * text read from its images on this device (P12 OCR), all folded. A note locked on this device (P11) is found by its title and tags only: its text and
 * file names stay out of the index, so a search does not reveal what it says.
 */
import type { StoreContext } from "./context";
import { fold } from "./text";

/** Rewrites the note's search row from its title, tags and body text. */
export function indexNote(ctx: StoreContext, noteId: string): void {
  const n = ctx.db.get<{ title: string; tags: string }>(
    "SELECT title, tags FROM notes WHERE id = ?",
    noteId,
  );
  ctx.db.run("DELETE FROM search WHERE note_id = ?", noteId);
  if (!n) return;
  const locked =
    ctx.db.get<{ locked: number }>("SELECT locked FROM note_prefs WHERE note_id = ?", noteId)
      ?.locked === 1;
  const text = locked
    ? undefined
    : ctx.db.get<{ text: string }>("SELECT text FROM note_text WHERE note_id = ?", noteId);
  const files = locked
    ? []
    : ctx.db
        .all<{ name: string; ocr_text: string | null }>(
          "SELECT name, ocr_text FROM attachments WHERE note_id = ?",
          noteId,
        )
        .flatMap((a) => [a.name.replace(/[._-]+/g, " "), a.ocr_text ?? ""])
        .filter((s) => s.trim() !== "");
  const body = [text?.text ?? "", ...files].join("\n");
  const tags = (JSON.parse(n.tags) as string[]).join(" ");
  ctx.db.run(
    "INSERT INTO search (note_id, title, body, tags) VALUES (?, ?, ?, ?)",
    noteId,
    fold(n.title),
    fold(body),
    fold(tags),
  );
}
