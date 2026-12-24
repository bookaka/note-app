/** Starting a note from a "New note" button: one that is left untouched is not kept. */
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import type { LocalStore } from "../../mobile/src/store";
import { go } from "./ui";

/** Notes made by a button in this visit, not yet left. */
const fresh = new Set<string>();

/** Makes an empty note and opens it. */
export function openNewNote(
  store: LocalStore,
  input: Parameters<LocalStore["createNote"]>[0] = {},
  parentId?: string,
): void {
  const n = store.createNote(input);
  if (parentId) store.setParent(n.id, parentId);
  fresh.add(n.id);
  go(`#/note/${n.id}`);
}

/** Nothing at all in the text (an image or an empty checklist is something). */
function untouched(doc: Y.Doc): boolean {
  const xml = doc.getXmlFragment(DOC_FRAGMENT_NAME).toString();
  return xml.replace(/<\/?paragraph[^>]*>/g, "").trim() === "";
}

/** Called when a note is left: a new one with no title, text, sub-pages or looks is removed. */
export function leaveNote(store: LocalStore, id: string, doc: Y.Doc): void {
  if (!fresh.delete(id) || !untouched(doc)) return;
  if (store.listChildNotes(id).length > 0 || store.listStyles()[id]) return;
  if (store.notePrefs(id).pinned) return;
  store.discardIfEmpty(id);
}
