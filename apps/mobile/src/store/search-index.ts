/** Keeps a note's search row in step with its title, tags and body text (all folded). */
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
  const text = ctx.db.get<{ text: string }>("SELECT text FROM note_text WHERE note_id = ?", noteId);
  const tags = (JSON.parse(n.tags) as string[]).join(" ");
  ctx.db.run(
    "INSERT INTO search (note_id, title, body, tags) VALUES (?, ?, ?, ?)",
    noteId,
    fold(n.title),
    fold(text?.text ?? ""),
    fold(tags),
  );
}
