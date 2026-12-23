/** Which task reminders are due now (pure, so it can be tested without a browser). */
import { addDays, atMinute, isDoneOn, isOnDay, toDay } from "../../mobile/src/tasks/dates";
import type { Task } from "../../mobile/src/tasks/model";

/** A reminder shows for this long after its time, so opening the page late does not replay the day. */
export const REMINDER_WINDOW_MS = 5 * 60_000;

export interface Due {
  key: string;
  /** The day the task is on (a reminder can come some days before it). */
  day: string;
  task: Task;
}

/** A reminder comes up to a week before its task, and a day more for one just after midnight. */
const MAX_LEAD_DAYS = 8;

export function dueReminders(tasks: Task[], now: Date, fired: ReadonlySet<string>): Due[] {
  const today = toDay(now);
  const days = Array.from({ length: MAX_LEAD_DAYS + 1 }, (_, i) => addDays(today, i));
  const out: Due[] = [];
  for (const task of tasks) {
    if (task.startMin === null || task.remindMin === null || task.parentId !== null) continue;
    for (const day of days) {
      const since = now.getTime() - atMinute(day, task.startMin - task.remindMin).getTime();
      if (since < 0 || since >= REMINDER_WINDOW_MS) continue;
      if (!isOnDay(task, day) || isDoneOn(task, day)) continue;
      const key = `${task.id}:${day}`;
      if (!fired.has(key)) out.push({ key, day, task });
    }
  }
  return out;
}
