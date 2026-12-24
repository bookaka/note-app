/** Calendar helpers on "YYYY-MM-DD" days (local, floating) and minutes since midnight. */
import type { Task } from "./model";

const pad = (n: number) => String(n).padStart(2, "0");

export function toDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseDay(day: string): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
}

export function addDays(day: string, n: number): string {
  const d = parseDay(day);
  d.setDate(d.getDate() + n);
  return toDay(d);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(day: string): number {
  return parseDay(day).getDay();
}

/** The same day-of-month n months on, or the last day of that month when it has no such day. */
export function addMonths(day: string, n: number): string {
  const d = parseDay(day);
  const want = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(want, last));
  return toDay(d);
}

/** The weeks (Monday first) that cover the month of the day: 4 to 6 rows of 7 days. */
export function monthGrid(day: string): string[][] {
  const first = `${day.slice(0, 8)}01`;
  const last = addDays(addMonths(first, 1), -1);
  const weeks: string[][] = [];
  for (let s = weekStart(first); s <= last; s = addDays(s, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(s, i)));
  }
  return weeks;
}

/** The Monday of the week that holds the day. */
export function weekStart(day: string): string {
  const w = weekdayOf(day);
  return addDays(day, -((w + 6) % 7));
}

export function daysBetween(from: string, to: string): number {
  const a = parseDay(from);
  const b = parseDay(to);
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

export function minutesOf(d: Date): number {
  return d.getHours() * 60 + d.getMinutes();
}

/** "14:30" or "2:30 PM". */
export function timeLabel(min: number, lang: "vi" | "en"): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (lang === "vi") return `${pad(h)}:${pad(m)}`;
  const ap = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad(m)} ${ap}`;
}

/** "14:00 – 15:00" (or just the start, or "" without a time). */
export function rangeLabel(t: Pick<Task, "startMin" | "endMin">, lang: "vi" | "en"): string {
  if (t.startMin === null) return "";
  if (t.endMin === null) return timeLabel(t.startMin, lang);
  return `${timeLabel(t.startMin, lang)} – ${timeLabel(t.endMin, lang)}`;
}

/** The local Date of a day and minute (for scheduling a notification). */
export function atMinute(day: string, min: number): Date {
  const d = parseDay(day);
  d.setMinutes(min);
  return d;
}

/** Whether a task shows on a day: its own day, or a day a repeat reaches (on or after its start). */
export function isOnDay(t: Pick<Task, "day" | "repeat">, day: string): boolean {
  if (t.day === null) return false;
  if (t.repeat === "none") return t.day === day;
  if (day < t.day) return false;
  if (t.repeat === "daily") return true;
  if (t.repeat === "weekdays") {
    const w = weekdayOf(day);
    return w >= 1 && w <= 5;
  }
  if (t.repeat === "monthly") {
    // a month without that day (the 31st) has it on its last day
    const d = parseDay(day);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return d.getDate() === Math.min(parseDay(t.day).getDate(), last);
  }
  return weekdayOf(day) === weekdayOf(t.day);
}

/** Whether a task was completed on that very day (a one-off task counts on the day it was ticked). */
export function wasDoneOn(t: Pick<Task, "doneDay" | "doneDays">, day: string): boolean {
  return t.doneDay === day || (t.doneDays?.includes(day) ?? false);
}

/** Whether a task counts as done on a day. */
export function isDoneOn(t: Pick<Task, "repeat" | "doneDay" | "doneDays">, day: string): boolean {
  if (t.repeat === "none") return t.doneDay !== null;
  return wasDoneOn(t, day);
}
