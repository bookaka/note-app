/**
 * Planning the morning: pick what today is for from what is left over and what has no day, put
 * those in the order to do them, and start the day. The three places tasks come from, and what
 * "start" does to them, live here so the web and the phone plan the same way.
 */
import { addDays, isDoneOn, weekdayOf } from "./dates";
import type { Task } from "./model";

export interface PlanChoices {
  /** Open tasks of an earlier day (one-off), oldest first. */
  earlier: Task[];
  /** Open tasks already on today: they are in the plan from the start. */
  today: Task[];
  /** Open tasks with no day (ideas), in their own order. */
  someday: Task[];
}

/** What there is to choose from. Steps of a task are not tasks to plan. */
export function planChoices(tasks: Task[], today: string): PlanChoices {
  const open = tasks.filter((t) => t.parentId === null && !isDoneOn(t, today));
  const byOrder = (a: Task, b: Task) =>
    (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
    a.createdAt - b.createdAt;
  return {
    earlier: open
      .filter((t) => t.repeat === "none" && t.day !== null && t.day < today)
      .sort((a, b) => a.day!.localeCompare(b.day!) || byOrder(a, b)),
    today: open
      .filter((t) => t.day === today)
      .sort((a, b) => (a.startMin ?? 24 * 60) - (b.startMin ?? 24 * 60) || byOrder(a, b)),
    someday: open.filter((t) => t.day === null && t.repeat === "none").sort(byOrder),
  };
}

/** The order to start with: what has a time first (by time), then the rest in the order picked. */
export function startingOrder(picked: Task[]): Task[] {
  const timed = picked.filter((t) => t.startMin !== null).sort((a, b) => a.startMin! - b.startMin!);
  return [...timed, ...picked.filter((t) => t.startMin === null)];
}

/** The pieces of the store the plan changes. */
export interface PlanStore {
  updateTask(id: string, patch: { day: string }): unknown;
  reorderTasks(ids: string[]): void;
}

/**
 * Starts the day: every picked task is on today, and the ones without a time are placed in the
 * order given. Returns what each task's day was, so the caller can offer Undo.
 */
export function startDay(
  store: PlanStore,
  ordered: Task[],
  today: string,
): { id: string; day: string | null }[] {
  const before = ordered.map((t) => ({ id: t.id, day: t.day }));
  for (const t of ordered) if (t.day !== today) store.updateTask(t.id, { day: today });
  store.reorderTasks(ordered.filter((t) => t.startMin === null).map((t) => t.id));
  return before;
}

/** Moves one item of a list up or down (the list is returned as it is when it cannot move). */
export function moveItem<T>(list: T[], index: number, by: -1 | 1): T[] {
  const to = index + by;
  if (index < 0 || to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[index], next[to]] = [next[to]!, next[index]!];
  return next;
}

/** The day starts at 4:00: before that, a new day has not begun for planning. */
export const DAY_STARTS_MIN = 4 * 60;

/**
 * Whether the plan should open by itself: the first time the Checklist is seen on a day (after
 * 4:00), when the setting is not off, and there is something to choose from that is not already
 * today. The caller then records the day, so it opens once.
 */
export function shouldAutoPlan(input: {
  setting: string | null;
  lastPlanned: string | null;
  today: string;
  nowMin: number;
  choices: PlanChoices;
}): boolean {
  if (input.setting === "off" || input.lastPlanned === input.today) return false;
  if (input.nowMin < DAY_STARTS_MIN) return false;
  return input.choices.earlier.length + input.choices.someday.length > 0;
}

/** Moves one item of a list to another place (drag and drop); a place outside the list changes nothing. */
export function moveTo<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  next.splice(to, 0, next.splice(from, 1)[0]!);
  return next;
}

/** The seven days of next week, from Monday. On a Sunday that is the week starting tomorrow. */
export function nextWeek(today: string): string[] {
  const monday = addDays(today, (8 - weekdayOf(today)) % 7 || 7);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/**
 * The one-off tasks to choose from for a week: what is left open from before it, what is on it
 * already, and what has no day. Steps and repeating tasks are not planned (those come by themselves).
 */
export function weekChoices(tasks: Task[], today: string, week: string[]): PlanChoices {
  const all = planChoices(
    tasks.filter((t) => t.repeat === "none" && !isDoneOn(t, today)),
    week[0]!,
  );
  const inWeek = tasks
    .filter(
      (t) =>
        t.parentId === null &&
        t.repeat === "none" &&
        t.doneDay === null &&
        t.day !== null &&
        week.includes(t.day),
    )
    .sort((a, b) => a.day!.localeCompare(b.day!) || (a.startMin ?? 1440) - (b.startMin ?? 1440));
  return { earlier: all.earlier, today: inWeek, someday: all.someday };
}

/** Puts tasks on the days chosen; returns the days they had, so the caller can offer Undo. */
export function planWeek(
  store: Pick<PlanStore, "updateTask">,
  tasks: Task[],
  days: ReadonlyMap<string, string>,
): { id: string; day: string | null }[] {
  const changed = tasks.filter((t) => days.has(t.id) && days.get(t.id) !== t.day);
  for (const t of changed) store.updateTask(t.id, { day: days.get(t.id)! });
  return changed.map((t) => ({ id: t.id, day: t.day }));
}
