/** Reminders for tasks (P14): a notification before a task starts. */
import type { ReminderEntry } from "../reminders";
import {
  addDays,
  atMinute,
  isDoneOn,
  isOnDay,
  timeLabel,
  toDay,
  wasDoneOn,
  weekdayOf,
} from "./dates";
import type { Task } from "./model";

/** How many occurrences of a weekday or monthly task are scheduled ahead. */
const OCCURRENCES = 8;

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
    if (t.repeat === "weekdays" || t.repeat === "monthly") {
      // The system cannot repeat these natively: the next few occurrences go in one by one, and
      // the list is made again every time the app looks at the tasks.
      let found = 0;
      for (let i = 0, day = today; i < 62 && found < OCCURRENCES; i++, day = addDays(day, 1)) {
        if (!isOnDay(t, day)) continue;
        const at = atMinute(day, t.startMin - t.remindMin).getTime();
        if (at <= now || wasDoneOn(t, day)) continue;
        found++;
        out.push({
          id: `task:${t.id}:${at}:none:${t.updatedAt}`,
          noteId: t.noteId ?? "",
          at,
          repeat: "none",
          title: t.title,
          body: body(timeLabel(t.startMin, lang), t.remindMin),
        });
      }
      continue;
    }
    const fire = atMinute(t.day, t.startMin - t.remindMin).getTime();
    if (t.repeat === "none" && fire <= now) continue;
    out.push({
      id: `task:${t.id}:${fire}:${t.repeat}:${t.updatedAt}`,
      noteId: t.noteId ?? "",
      at: fire,
      repeat: t.repeat as "none" | "daily" | "weekly",
      title: t.title,
      body: body(timeLabel(t.startMin, lang), t.remindMin),
    });
  }
  return out;
}

/** The hour the morning summary arrives. */
export const SUMMARY_HOUR = 8;

/**
 * One notification at 8:00 on each of the next days that has open tasks ("5 to do today" and the
 * first few titles). Steps are not counted. The id carries the count, so a change replaces it.
 */
export function morningSummaries(
  tasks: Task[],
  now: number,
  title: (n: number) => string,
  days = 7,
): ReminderEntry[] {
  const out: ReminderEntry[] = [];
  for (let i = 0, day = toDay(new Date(now)); i < days; i++, day = addDays(day, 1)) {
    const at = atMinute(day, SUMMARY_HOUR * 60).getTime();
    if (at <= now) continue;
    const open = tasks
      .filter((t) => t.parentId === null && isOnDay(t, day) && !isDoneOn(t, day))
      .sort(
        (a, b) => (a.startMin ?? 24 * 60) - (b.startMin ?? 24 * 60) || a.createdAt - b.createdAt,
      );
    if (open.length === 0) continue;
    out.push({
      id: `summary:${day}:${open.length}`,
      noteId: "",
      at,
      repeat: "none",
      title: title(open.length),
      body: open
        .slice(0, 3)
        .map((t) => t.title)
        .join(" · "),
    });
  }
  return out;
}

/** When the evening review nudge arrives unless another time is chosen (minutes of the day). */
export const REVIEW_AT = 21 * 60;

/** The chosen time of the review nudge, from the setting. */
export function reviewTime(setting: string | null): number {
  const n = setting === null || setting === "" ? NaN : Number(setting);
  return Number.isInteger(n) && n >= 0 && n < 24 * 60 ? n : REVIEW_AT;
}

/**
 * One quiet nudge in the evening of each of the next days: "How did today go?". It is only for a day
 * that has any task (open or done) so an unused app stays silent. On a Sunday it is about the week
 * instead, when anything was done or planned in it.
 */
export function eveningReviews(
  tasks: Task[],
  now: number,
  text: { title: string; body: string; weekTitle: string; weekBody: string },
  atMin = REVIEW_AT,
  days = 7,
): ReminderEntry[] {
  const out: ReminderEntry[] = [];
  for (let i = 0, day = toDay(new Date(now)); i < days; i++, day = addDays(day, 1)) {
    const at = atMinute(day, atMin).getTime();
    if (at <= now) continue;
    const sunday = weekdayOf(day) === 0;
    const span = sunday ? Array.from({ length: 7 }, (_, n) => addDays(day, -n)) : [day];
    const any = tasks.some(
      (t) => t.parentId === null && span.some((d) => isOnDay(t, d) || wasDoneOn(t, d)),
    );
    if (!any) continue;
    out.push({
      id: `review:${sunday ? "week:" : ""}${day}:${atMin}`,
      noteId: "",
      at,
      repeat: "none",
      title: sunday ? text.weekTitle : text.title,
      body: sunday ? text.weekBody : text.body,
    });
  }
  return out;
}
