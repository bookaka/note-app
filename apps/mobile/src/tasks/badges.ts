/** The time shown beside each checklist item of a note that has a task, on the phone and on the web. */
import type { TaskBadge } from "@note/shared";
import type { useT } from "../store/provider";
import { isDoneOn, rangeLabel } from "./dates";
import { type Lang, relativeDay } from "./format";
import type { Task } from "./model";

type T = ReturnType<typeof useT>["t"];

export function remindText(t: T, min: number): string {
  if (min === 0) return t("remindAtStart");
  if (min % 1440 === 0) return t("remindDays", { n: min / 1440 });
  if (min % 60 === 0) return t("remindHours", { n: min / 60 });
  return t("remindMinutes", { n: min });
}

/** `tasks` are the note's tasks as shown (see effectiveTasks). One with neither day nor time has no badge. */
export function taskBadges(t: T, lang: Lang, tasks: Task[], today: string): TaskBadge[] {
  return tasks.flatMap((task) => {
    if (!task.itemKey) return [];
    const done = isDoneOn(task, today);
    const overdue = !done && task.repeat === "none" && task.day !== null && task.day < today;
    const when = [
      task.day !== null && task.day !== today ? relativeDay(lang, task.day, today) : "",
      rangeLabel(task, lang),
    ]
      .filter(Boolean)
      .join(", ");
    if (when === "") return [];
    return [
      {
        key: task.itemKey,
        label: when,
        ...(task.remindMin !== null && task.startMin !== null
          ? { remind: remindText(t, task.remindMin) }
          : {}),
        tone: done ? ("done" as const) : overdue ? ("danger" as const) : ("accent" as const),
      },
    ];
  });
}
