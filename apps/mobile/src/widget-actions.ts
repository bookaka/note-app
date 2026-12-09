/**
 * Marking to-dos done from the home-screen widgets (P12). Android runs this in the widget's task
 * (the app's JS, possibly without the app on screen); iOS widgets cannot run the app's code, so
 * they queue the taps in the shared App Group and the app applies them when it next runs. Either
 * way the change is one ordinary local edit of the note's body: stored, then synced like typing.
 */
import * as Y from "yjs";
import type { LocalStore } from "./store";
import { plainText } from "./note-text";
import { setTaskItemChecked } from "./widget-data";

export interface WidgetCheck {
  noteId: string;
  key: string;
}

/** Applies one tap; true when the item was open and is now done. */
export function applyWidgetCheck(store: LocalStore, c: WidgetCheck): boolean {
  if (store.notePrefs(c.noteId).locked) return false; // never shown on the widget; ignore a stale tap
  return setNoteItemChecked(store, c.noteId, c.key, true);
}

/**
 * Ticks or unticks one checklist item of a note as an ordinary local edit (stored, then synced like
 * typing). True when the item existed and changed. Used by the widget and by tasks linked to items.
 */
export function setNoteItemChecked(
  store: LocalStore,
  noteId: string,
  key: string,
  checked: boolean,
): boolean {
  const note = store.getNote(noteId);
  if (!note || note.deletedAt !== null) return false;
  const c = { noteId, key };
  const doc = new Y.Doc();
  for (const u of store.loadBody(c.noteId)) {
    try {
      Y.applyUpdate(doc, u);
    } catch {
      // skip a damaged stored update
    }
  }
  let update: Uint8Array | null = null;
  doc.on("update", (u: Uint8Array) => {
    update = u;
  });
  if (!setTaskItemChecked(doc, c.key, checked) || !update) return false;
  store.appendBody(c.noteId, update, plainText(doc));
  for (const fn of listeners) fn(c.noteId, update);
  return true;
}

type EditListener = (noteId: string, update: Uint8Array) => void;
const listeners = new Set<EditListener>();

/** The open note screen hears widget edits, to show them at once (returns the function that stops). */
export function onWidgetEdit(fn: EditListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Reads the queued iOS taps (a JSON array); malformed entries are dropped. */
export function parseQueuedChecks(raw: string | null): WidgetCheck[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return [];
    return list.flatMap((c: unknown) => {
      const o = c as { noteId?: unknown; key?: unknown };
      return typeof o?.noteId === "string" && typeof o.key === "string"
        ? [{ noteId: o.noteId, key: o.key }]
        : [];
    });
  } catch {
    return [];
  }
}
