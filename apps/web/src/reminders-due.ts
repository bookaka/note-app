/** Which task reminders are due now (pure, so it can be tested without a browser). */
import { atMinute, isDoneOn, isOnDay, toDay } from "../../mobile/src/tasks/dates";
import type { Task } from "../../mobile/src/tasks/model";

/** A reminder shows for this long after its time, so opening the page late does not replay the day. */
export const REMINDER_WINDOW_MS = 5 * 60_000;

export interface Due {
  key: string;
  task: Task;
}

export function dueReminders(tasks: Task[], now: Date, fired: ReadonlySet<string>): Due[] {
  const today = toDay(now);
  const out: Due[] = [];
  for (const task of tasks) {
    if (task.startMin === null || task.remindMin === null || task.parentId !== null) continue;
    if (!isOnDay(task, today) || isDoneOn(task, today)) continue;
    const due = atMinute(today, task.startMin - task.remindMin).getTime();
    const key = `${task.id}:${today}`;
    if (now.getTime() >= due && now.getTime() - due < REMINDER_WINDOW_MS && !fired.has(key)) {
      out.push({ key, task });
    }
  }
  return out;
}
