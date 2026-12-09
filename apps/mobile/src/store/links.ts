/**
 * Links between notes: writing [[Another note]] in a note links to the note with that title, and
 * the other note lists this one under "Mentioned in". Nothing is stored: the links are read from the
 * notes' text, so editing a text or a title is enough (titles match without caring about case or
 * diacritics; locked notes are left out).
 */
import type { StoreContext } from "./context";
import { lockedNoteIds } from "./prefs";
import { fold } from "./text";

const LINK = /\[\[([^[\]\n]{1,200})\]\]/g;

export interface NoteLinks {
  /** The notes this one links to; id is null when no note has that title yet. */
  outgoing: { title: string; id: string | null }[];
  /** The notes whose text links to this one. */
  backlinks: { id: string; title: string }[];
}

/** The titles written as [[title]] in a text, once each, in order. */
export function linkTitles(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(LINK)) {
    const title = (m[1] ?? "").trim();
    const key = fold(title);
    if (title !== "" && !seen.has(key)) {
      seen.add(key);
      out.push(title);
    }
  }
  return out;
}

export function noteLinks(ctx: StoreContext, noteId: string): NoteLinks {
  const notes = ctx.db.all<{ id: string; title: string }>(
    "SELECT id, title FROM notes WHERE space = ? AND deleted_at IS NULL",
    ctx.space,
  );
  const me = notes.find((n) => n.id === noteId);
  const locked = lockedNoteIds(ctx);
  const byTitle = new Map<string, string>();
  for (const n of notes) {
    const key = fold(n.title.trim());
    if (key !== "" && n.id !== noteId && !byTitle.has(key)) byTitle.set(key, n.id);
  }
  const mine = ctx.db.get<{ text: string }>("SELECT text FROM note_text WHERE note_id = ?", noteId);
  const outgoing = locked.has(noteId)
    ? []
    : linkTitles(mine?.text ?? "").map((title) => ({
        title,
        id: byTitle.get(fold(title)) ?? null,
      }));

  const backlinks: { id: string; title: string }[] = [];
  const myKey = me ? fold(me.title.trim()) : "";
  if (myKey !== "") {
    const rows = ctx.db.all<{ id: string; title: string; text: string }>(
      `SELECT n.id, n.title, t.text FROM notes n JOIN note_text t ON t.note_id = n.id
       WHERE n.space = ? AND n.deleted_at IS NULL AND n.id != ? AND t.text LIKE '%[[%'
       ORDER BY n.updated_at DESC`,
      ctx.space,
      noteId,
    );
    for (const r of rows) {
      if (locked.has(r.id)) continue;
      if (linkTitles(r.text).some((x) => fold(x) === myKey))
        backlinks.push({ id: r.id, title: r.title });
    }
  }
  return { outgoing, backlinks };
}
