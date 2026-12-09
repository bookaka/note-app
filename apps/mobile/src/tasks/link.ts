/**
 * Tasks that came from a checklist item (P14). For such a task the ITEM in the note is the truth
 * about "done": a note syncs by CRDT, so devices agree on it without racing a second copy of the
 * state. The task's own doneDay is kept in step when it is changed here, and is used when the item
 * can no longer be found (the note or the item was deleted).
 */
import * as Y from "yjs";
import type { LocalStore } from "../store";
import { setNoteItemChecked } from "../widget-actions";
import { taskItems } from "../widget-data";
import type { Task } from "./model";

interface Cached {
  stamp: number;
  states: Map<string, boolean>;
}
const cache = new Map<string, Cached>();

/** The ticked state of every checklist item of a note, kept until the note changes. */
function itemStates(store: LocalStore, noteId: string): Map<string, boolean> {
  const note = store.getNote(noteId);
  if (!note || note.deletedAt !== null) return new Map();
  const id = `${store.space}|${noteId}`;
  const hit = cache.get(id);
  if (hit && hit.stamp === note.updatedAt) return hit.states;
  const doc = new Y.Doc();
  for (const u of store.loadBody(noteId)) {
    try {
      Y.applyUpdate(doc, u);
    } catch {
      // skip a damaged stored update
    }
  }
  const states = new Map(taskItems(doc).map((i) => [i.key, i.checked]));
  cache.set(id, { stamp: note.updatedAt, states });
  return states;
}

/**
 * The tasks as they should be shown: a linked task's done state comes from its checklist item
 * (done today if it is ticked), the rest are as stored.
 */
export function effectiveTasks(store: LocalStore, tasks: Task[], today: string): Task[] {
  const notes = new Set<string>();
  for (const t of tasks) if (t.noteId && t.itemKey && t.repeat === "none") notes.add(t.noteId);
  if (notes.size === 0) return tasks;
  const states = new Map([...notes].map((id) => [id, itemStates(store, id)]));
  return tasks.map((t) => {
    if (!t.noteId || !t.itemKey || t.repeat !== "none") return t;
    const ticked = states.get(t.noteId)?.get(t.itemKey);
    if (ticked === undefined) return t;
    return { ...t, doneDay: ticked ? (t.doneDay ?? today) : null };
  });
}

/** Ticks or unticks a task; a task made from a checklist item also ticks or unticks the item. */
export function completeTask(store: LocalStore, task: Task, done: boolean, today: string): void {
  store.setTaskDone(task.id, done, today);
  if (task.noteId && task.itemKey && task.repeat === "none") {
    setNoteItemChecked(store, task.noteId, task.itemKey, done);
  }
}
