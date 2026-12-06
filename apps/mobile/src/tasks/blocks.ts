/** Time blocks: dropping a task on an hour gives it a start and a length; taking it out clears them. */
import type { Task } from "./model";

/** How long a new block is, in minutes. */
export const DEFAULT_BLOCK = 30;

/** The first and last hour shown in a day's schedule. */
export const DAY_HOURS = { from: 6, to: 22 } as const;

/** What to change on a task dropped on an hour (the length it had is kept when it already had one). */
export function blockPatch(
  task: Pick<Task, "startMin" | "endMin">,
  hour: number,
): { startMin: number; endMin: number | null } {
  const start = hour * 60;
  const length =
    task.startMin !== null && task.endMin !== null ? task.endMin - task.startMin : DEFAULT_BLOCK;
  const end = Math.min(start + length, 1439);
  return { startMin: start, endMin: end > start ? end : null };
}

/** What to change on a task taken out of the schedule (a reminder needs a start time, so it goes too). */
export const clearBlockPatch = { startMin: null, endMin: null, remindMin: null } as const;
