/**
 * The history of a repeating task: the last weeks as a grid of days, and how often it was done. Like the
 * review it only says what happened: no streak to keep and no score.
 */
import { addDays, isOnDay, wasDoneOn, weekStart } from "./dates";
import type { Task } from "./model";

/**
 * done: completed that day. missed: it was for that day, which is over. today: it is for today and not
 * done yet. off: not a day of this task, still to come, or from before its first completed day (the app
 * cannot tell a missed day from one it never recorded).
 */
export type DayState = "done" | "missed" | "today" | "off";

export interface TaskHistory {
  /** Weeks of seven days, Monday first, the current week last. */
  weeks: { day: string; state: DayState }[][];
  /** Completed days in the weeks shown, and in all. */
  recent: number;
  total: number;
}

export const HISTORY_WEEKS = 5;

export function taskHistory(
  t: Pick<Task, "day" | "repeat" | "doneDay" | "doneDays">,
  today: string,
): TaskHistory {
  const doneDays = t.doneDays ?? (t.doneDay === null ? [] : [t.doneDay]);
  const first = doneDays[0];
  const stateOf = (day: string): DayState => {
    if (wasDoneOn(t, day)) return "done";
    if (!isOnDay(t, day)) return "off";
    if (day === today) return "today";
    return day < today && first !== undefined && day > first ? "missed" : "off";
  };
  const start = addDays(weekStart(today), -7 * (HISTORY_WEEKS - 1));
  const weeks = Array.from({ length: HISTORY_WEEKS }, (_, w) =>
    Array.from({ length: 7 }, (_, i) => {
      const day = addDays(start, w * 7 + i);
      return { day, state: stateOf(day) };
    }),
  );
  return {
    weeks,
    recent: weeks.flat().filter((d) => d.state === "done").length,
    total: doneDays.length,
  };
}
