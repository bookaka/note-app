/** Reminders for tasks (P14): a notification before a task starts. */
import type { ReminderEntry } from "../reminders";
import { atMinute, isDoneOn, timeLabel, toDay } from "./dates";
import type { Task } from "./model";

/**
 * The notifications the tasks want. A one-off task needs a future time; a repeating one is
 * scheduled by its time of day (and weekday), so it keeps firing. The id carries the time and the
 * edit stamp, so changing a task replaces its notification.
 */
export function taskReminders(
  tasks: Task[],
  now: number,
  lang: "vi" | "en",
  body: (time: string, before: number) => string,
): ReminderEntry[] {
  const today = toDay(new Date(now));
  const out: ReminderEntry[] = [];
  for (const t of tasks) {
    if (t.day === null || t.startMin === null || t.remindMin === null) continue;
    if (t.repeat === "none" && isDoneOn(t, today)) continue;
    const fire = atMinute(t.day, t.startMin - t.remindMin).getTime();
    if (t.repeat === "none" && fire <= now) continue;
    out.push({
      id: `task:${t.id}:${fire}:${t.repeat}:${t.updatedAt}`,
      noteId: t.noteId ?? "",
      at: fire,
      repeat: t.repeat,
      title: t.title,
      body: body(timeLabel(t.startMin, lang), t.remindMin),
    });
  }
  return out;
}
