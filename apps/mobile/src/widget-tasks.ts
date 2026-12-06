/**
 * The tasks of today as the home-screen widget shows them (P14): what is overdue or still open
 * today, in the order of the Checklist screen. A task made from a checklist item also hides that
 * item from the note section, so nothing shows twice.
 */
import { rangeLabel, toDay } from "./tasks/dates";
import { todayGroups } from "./tasks/groups";
import { effectiveTasks } from "./tasks/link";
import type { LocalStore } from "./store";
import { WIDGET_MAX_ITEMS, type WidgetTask } from "./widget-data";

export const WIDGET_MAX_TASKS = 6;

export interface WidgetTasks {
  list: WidgetTask[];
  /** Open tasks of today in all (the list is cut at WIDGET_MAX_TASKS). */
  open: number;
  /** "noteId:itemKey" of the tasks made from checklist items. */
  linked: string[];
  /** Tasks of today already done. */
  done: number;
}

export function widgetTasks(store: LocalStore, now: number, lang: "vi" | "en"): WidgetTasks {
  const today = toDay(new Date(now));
  const tasks = effectiveTasks(store, store.listTasks(), today);
  const groups = todayGroups(tasks, today);
  const done = groups.find((g) => g.key === "done")?.tasks.length ?? 0;
  const open = groups
    .filter((g) => g.key !== "done")
    .flatMap((g) => g.tasks.map((t) => ({ t, late: g.key === "overdue" })));
  const linked = tasks.flatMap((t) => (t.noteId && t.itemKey ? [`${t.noteId}:${t.itemKey}`] : []));
  return {
    list: open.slice(0, Math.min(WIDGET_MAX_TASKS, WIDGET_MAX_ITEMS)).map(({ t, late }) => ({
      id: t.id,
      title: t.title,
      time: rangeLabel(t, lang),
      late,
    })),
    open: open.length,
    linked,
    done,
  };
}
