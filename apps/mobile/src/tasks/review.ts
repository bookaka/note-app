/**
 * The review of a day and of a week: what got done, what is still open, and a line for a daily log.
 * No streaks and no score: only what happened. The numbers count one-off tasks by the day they were
 * done (a repeating task keeps only its last day).
 */
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { plainText } from "../note-text";
import type { LocalStore } from "../store";
import { addDays } from "./dates";
import type { Task } from "./model";

export interface DayReview {
  /** Tasks done on the day. */
  done: Task[];
  /** Tasks that were for the day (or earlier) and are still open. */
  open: Task[];
}

export function dayReview(tasks: Task[], day: string): DayReview {
  const top = tasks.filter((t) => t.parentId === null);
  return {
    done: top.filter((t) => t.doneDay === day),
    open: top.filter((t) => t.doneDay === null && t.day !== null && t.day <= day),
  };
}

export interface WeekReview {
  /** The seven days ending on `end`, with how many tasks were done on each. */
  days: { day: string; done: number }[];
  total: number;
  /** The day with the most done (null when nothing was done). */
  best: string | null;
  /** Done tasks by list, the biggest first ("" = no list). */
  byList: { list: string; done: number }[];
}

export function weekReview(tasks: Task[], end: string): WeekReview {
  const days = Array.from({ length: 7 }, (_, i) => addDays(end, i - 6));
  const inWeek = tasks.filter(
    (t) => t.parentId === null && t.doneDay !== null && days.includes(t.doneDay),
  );
  const per = days.map((day) => ({ day, done: inWeek.filter((t) => t.doneDay === day).length }));
  const lists = new Map<string, number>();
  for (const t of inWeek) lists.set(t.list, (lists.get(t.list) ?? 0) + 1);
  const top = per.reduce((a, b) => (b.done > a.done ? b : a), per[0]!);
  return {
    days: per,
    total: inWeek.length,
    best: top.done > 0 ? top.day : null,
    byList: [...lists.entries()]
      .map(([list, done]) => ({ list, done }))
      .sort((a, b) => b.done - a.done || a.list.localeCompare(b.list)),
  };
}

/** The title of the note that collects the one-line journal. */
export const DAILY_LOG_TITLE = "Daily log";

/** Adds one line, "2026-12-06: text", at the end of the "Daily log" note (made if it is missing). */
export function addToDailyLog(store: LocalStore, day: string, line: string): string {
  const existing = store
    .listAllNotes()
    .find((n) => n.title === DAILY_LOG_TITLE && n.deletedAt === null);
  const note = existing ?? store.createNote({ title: DAILY_LOG_TITLE });
  const doc = new Y.Doc();
  for (const u of store.loadBody(note.id)) {
    try {
      Y.applyUpdate(doc, u);
    } catch {
      // skip a damaged stored update
    }
  }
  const before = Y.encodeStateVector(doc);
  doc.transact(() => {
    const fragment = doc.getXmlFragment(DOC_FRAGMENT_NAME);
    const p = new Y.XmlElement("paragraph");
    fragment.insert(fragment.length, [p]);
    const text = new Y.XmlText();
    p.insert(0, [text]);
    text.insert(0, `${day}: ${line.trim()}`);
  });
  store.appendBody(note.id, Y.encodeStateAsUpdate(doc, before), plainText(doc));
  return note.id;
}
