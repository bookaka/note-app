/**
 * Tasks (P14): things to do, with an optional day, a start and end time, a reminder before the
 * start, a repeat, a list and a priority. A task may point at one checklist item of a note
 * (noteId + itemKey): ticking either one ticks the other.
 *
 * Days and times are "floating": a day is "YYYY-MM-DD" and a time is minutes since local midnight,
 * so "9:00 tomorrow" stays 9:00 on a phone that changes time zone.
 */

export type Repeat = "none" | "daily" | "weekdays" | "weekly" | "monthly";

export interface Task {
  id: string;
  title: string;
  /** The day it is for ("YYYY-MM-DD", local), or null for "no date". */
  day: string | null;
  /** Start and end, minutes since local midnight (0..1439); null when the task has no time. */
  startMin: number | null;
  endMin: number | null;
  /** Minutes before the start to remind; 0 = at the start, null = no reminder. */
  remindMin: number | null;
  repeat: Repeat;
  /** The list it belongs to ("Công việc", "Cá nhân"…), "" for none. */
  list: string;
  priority: boolean;
  /**
   * The day it was last completed. A one-off task is done when this is set; a repeating task is
   * done on the days it was completed.
   */
  doneDay: string | null;
  /** Every day a repeating task was completed, oldest first (absent on a one-off task). */
  doneDays?: string[];
  /** The note and checklist item it came from (the item's stable Yjs id, "client:clock"). */
  noteId: string | null;
  itemKey: string | null;
  /** The task this is a step of (one level only); steps have no day, time or repeat of their own. */
  parentId: string | null;
  /** The place the person gave it among tasks that have no time of day; null = not placed. */
  order: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface TaskInput {
  title: string;
  day?: string | null;
  startMin?: number | null;
  endMin?: number | null;
  remindMin?: number | null;
  repeat?: Repeat;
  list?: string;
  priority?: boolean;
  noteId?: string | null;
  itemKey?: string | null;
  parentId?: string | null;
  order?: number | null;
}

export const MAX_TITLE = 300;
export const MAX_LIST = 60;
export const REMIND_CHOICES = [0, 5, 15, 60, 1440] as const;
export const DEFAULT_REMIND = 15;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isDay(s: unknown): s is string {
  if (typeof s !== "string" || !DAY.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

/** Whether a task's fields are consistent (the same rules the server applies). */
export function validTask(
  t: Pick<Task, "title" | "day" | "startMin" | "endMin" | "remindMin" | "list">,
): boolean {
  const title = t.title.trim();
  if (title === "" || [...title].length > MAX_TITLE || [...t.list].length > MAX_LIST) return false;
  if (t.day !== null && !isDay(t.day)) return false;
  const minOk = (m: number | null) => m === null || (Number.isInteger(m) && m >= 0 && m <= 1439);
  if (!minOk(t.startMin) || !minOk(t.endMin)) return false;
  if (t.endMin !== null && t.startMin === null) return false;
  if (t.startMin !== null && t.endMin !== null && t.endMin <= t.startMin) return false;
  if (t.startMin !== null && t.day === null) return false;
  if (
    t.remindMin !== null &&
    (!Number.isInteger(t.remindMin) || t.remindMin < 0 || t.remindMin > 10080)
  ) {
    return false;
  }
  if (t.remindMin !== null && t.startMin === null) return false;
  return true;
}
