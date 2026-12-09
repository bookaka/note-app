/** Sorting and grouping tasks for the Checklist screen. */
import { addDays, isDoneOn, isOnDay } from "./dates";
import type { Task } from "./model";

export type Filter = "today" | "upcoming" | "nodate";

export type GroupKey =
  "overdue" | "anytime" | "morning" | "afternoon" | "evening" | "done" | `day:${string}` | "nodate";

export interface Group {
  key: GroupKey;
  tasks: Task[];
}

/** The part of the day a start time belongs to. */
export function partOfDay(startMin: number): "morning" | "afternoon" | "evening" {
  if (startMin < 12 * 60) return "morning";
  if (startMin < 18 * 60) return "afternoon";
  return "evening";
}

// Time first; among tasks without a time, the order the person gave them; then flagged ones.
const byTime = (a: Task, b: Task) =>
  (a.startMin ?? 24 * 60) - (b.startMin ?? 24 * 60) ||
  (a.order ?? Infinity) - (b.order ?? Infinity) ||
  Number(b.priority) - Number(a.priority) ||
  a.createdAt - b.createdAt;

/** Tasks of a day (the tasks for "Today" on today): overdue first, then by part of day, then done. */
export function todayGroups(tasks: Task[], today: string): Group[] {
  const overdue: Task[] = [];
  const buckets: Record<"anytime" | "morning" | "afternoon" | "evening", Task[]> = {
    anytime: [],
    morning: [],
    afternoon: [],
    evening: [],
  };
  const done: Task[] = [];
  for (const t of tasks) {
    if (t.day === null) continue;
    if (t.repeat === "none" && t.day < today && !isDoneOn(t, today)) {
      overdue.push(t);
    } else if (isOnDay(t, today)) {
      if (isDoneOn(t, today)) done.push(t);
      else buckets[t.startMin === null ? "anytime" : partOfDay(t.startMin)].push(t);
    }
  }
  const out: Group[] = [
    { key: "overdue", tasks: overdue.sort((a, b) => a.day!.localeCompare(b.day!) || byTime(a, b)) },
  ];
  for (const key of ["anytime", "morning", "afternoon", "evening"] as const) {
    out.push({ key, tasks: buckets[key].sort(byTime) });
  }
  out.push({ key: "done", tasks: done.sort(byTime) });
  return out.filter((g) => g.tasks.length > 0);
}

/** Tasks after today, one group per day (the next 30 days). */
export function upcomingGroups(tasks: Task[], today: string): Group[] {
  const byDay = new Map<string, Task[]>();
  for (const t of tasks) {
    if (t.day === null || t.day <= today || isDoneOn(t, t.day)) continue;
    if (t.day > addDays(today, 30)) continue;
    (byDay.get(t.day) ?? byDay.set(t.day, []).get(t.day)!).push(t);
  }
  return [...byDay.keys()]
    .sort()
    .map((d) => ({ key: `day:${d}` as const, tasks: byDay.get(d)!.sort(byTime) }));
}

/** Tasks without a day: open ones, then done ones. */
export function noDateGroups(tasks: Task[]): Group[] {
  const open = tasks
    .filter((t) => t.day === null && t.doneDay === null)
    .sort((a, b) => a.createdAt - b.createdAt);
  const done = tasks.filter((t) => t.day === null && t.doneDay !== null);
  return [
    { key: "nodate" as const, tasks: open },
    { key: "done" as const, tasks: done },
  ].filter((g) => g.tasks.length > 0);
}

export function counts(
  tasks: Task[],
  today: string,
): { today: number; upcoming: number; nodate: number } {
  return {
    today: todayGroups(tasks, today).reduce(
      (n, g) => n + (g.key === "done" ? 0 : g.tasks.length),
      0,
    ),
    upcoming: upcomingGroups(tasks, today).reduce((n, g) => n + g.tasks.length, 0),
    nodate: noDateGroups(tasks).reduce((n, g) => n + (g.key === "done" ? 0 : g.tasks.length), 0),
  };
}

/** How many of today's tasks are done, and the total (overdue ones count when still open). */
export function progress(tasks: Task[], today: string): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const g of todayGroups(tasks, today)) {
    total += g.tasks.length;
    if (g.key === "done") done += g.tasks.length;
  }
  return { done, total };
}

/** The next task that starts later today (not done), for "Next at 14:00". */
export function nextToday(tasks: Task[], today: string, nowMin: number): Task | undefined {
  return tasks
    .filter(
      (t) =>
        isOnDay(t, today) && !isDoneOn(t, today) && t.startMin !== null && t.startMin >= nowMin,
    )
    .sort(byTime)[0];
}
