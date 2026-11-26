/**
 * What a search box understands (pure: the app and the web both use it). Plain words search as
 * before; a few operators narrow the result:
 *   #tag or tag:x   a note with that tag, or a task in that list
 *   is:pinned       pinned notes          is:note / is:task   only notes / only tasks
 *   is:done / is:open   finished or unfinished tasks
 * An operator alone ("is:pinned") lists everything it matches.
 */
import { fold } from "./store/text";
import type { Task } from "./tasks/model";

export interface SearchQuery {
  /** The words left after the operators were taken out. */
  text: string;
  tags: string[];
  pinned: boolean;
  kind: "note" | "task" | null;
  done: boolean | null;
}

/** The operators the box offers as suggestions. */
export const OPERATORS = ["is:pinned", "is:task", "is:note", "is:open", "is:done", "#"] as const;

export function parseSearchQuery(raw: string): SearchQuery {
  const q: SearchQuery = { text: "", tags: [], pinned: false, kind: null, done: null };
  const words: string[] = [];
  for (const word of raw.trim().split(/\s+/)) {
    if (word === "") continue;
    const w = word.toLowerCase();
    if (w === "is:pinned") q.pinned = true;
    else if (w === "is:note") q.kind = "note";
    else if (w === "is:task") q.kind = "task";
    else if (w === "is:done") q.done = true;
    else if (w === "is:open") q.done = false;
    else if (w.startsWith("tag:") && w.length > 4) q.tags.push(fold(word.slice(4)));
    else if (w.startsWith("#") && w.length > 1) q.tags.push(fold(word.slice(1)));
    else if (w === "#")
      continue; // a lone # is the chip being typed
    else words.push(word);
  }
  q.text = words.join(" ");
  return q;
}

/** True when an operator is in use (so a query with no words still lists something). */
export function hasOperators(q: SearchQuery): boolean {
  return q.tags.length > 0 || q.pinned || q.kind !== null || q.done !== null;
}

/** Whether notes are part of the result (the "is:task" and "is:done/open" operators turn them off). */
export function wantsNotes(q: SearchQuery): boolean {
  return q.kind !== "task" && q.done === null;
}

/** Whether tasks are part of the result (is:note and is:pinned turn them off). */
export function wantsTasks(q: SearchQuery): boolean {
  return q.kind !== "note" && !q.pinned;
}

export function noteMatches(note: { tags: string[]; pinned: boolean }, q: SearchQuery): boolean {
  if (q.pinned && !note.pinned) return false;
  const have = note.tags.map(fold);
  return q.tags.every((t) => have.includes(t));
}

export function taskMatches(
  task: Pick<Task, "title" | "list" | "doneDay">,
  q: SearchQuery,
): boolean {
  if (q.done !== null && (task.doneDay !== null) !== q.done) return false;
  if (q.tags.length > 0 && !q.tags.every((t) => fold(task.list) === t)) return false;
  const needle = fold(q.text);
  return needle === "" || fold(task.title).includes(needle) || fold(task.list).includes(needle);
}

/** What to offer when nothing matched: drop the filters, or make the thing that was looked for. */
export function noResultActions(q: SearchQuery): ("clear" | "note" | "task")[] {
  const out: ("clear" | "note" | "task")[] = [];
  if (hasOperators(q) && q.text !== "") out.push("clear");
  if (q.text !== "") {
    if (wantsNotes(q) || q.kind === "note") out.push("note");
    if (wantsTasks(q) || q.kind === "task") out.push("task");
  }
  return out;
}
