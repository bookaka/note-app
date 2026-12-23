/** Time blocks: dropping a task on an hour gives it a start and a length; taking it out clears them. */
import type { Task } from "./model";

/** How long a new block is, in minutes. */
export const DEFAULT_BLOCK = 30;

/** The first and last hour shown in a day's schedule. */
export const DAY_HOURS = { from: 6, to: 22 } as const;

/** The grid's step, in minutes. */
export const SNAP = 15;

/** Rounds minutes to the nearest step, inside the day. */
export function snap(min: number): number {
  return Math.max(0, Math.min(1425, Math.round(min / SNAP) * SNAP));
}

/** How long a task's block is (a task with a start and no end shows as the default length). */
export function lengthOf(task: Pick<Task, "startMin" | "endMin">): number {
  return task.startMin !== null && task.endMin !== null && task.endMin > task.startMin
    ? task.endMin - task.startMin
    : DEFAULT_BLOCK;
}

/** What to change on a task dropped at a minute of the day (the length it had is kept). */
export function blockPatch(
  task: Pick<Task, "startMin" | "endMin">,
  atMin: number,
): { startMin: number; endMin: number | null } {
  const start = snap(atMin);
  const end = Math.min(start + lengthOf(task), 1439);
  return { startMin: start, endMin: end > start ? end : null };
}

/** The day a dropped task moves to, when it was on another one (an overdue task put on today's hours). */
export function dayPatch(task: Pick<Task, "day">, day: string): { day?: string } {
  return task.day === day ? {} : { day };
}

/** What to change when a block's bottom edge is pulled to a minute (at least one step long). */
export function resizePatch(
  task: Pick<Task, "startMin" | "endMin">,
  toMin: number,
): { endMin: number } {
  const start = task.startMin ?? 0;
  return { endMin: Math.min(1439, Math.max(start + SNAP, snap(toMin))) };
}

/** Side-by-side columns for blocks that overlap: each block gets its column and how many share its row. */
export function layoutBlocks(
  items: { id: string; start: number; end: number }[],
): Map<string, { col: number; cols: number }> {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const out = new Map<string, { col: number; cols: number }>();
  let cluster: { id: string; start: number; end: number; col: number }[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const cols = cluster.reduce((m, x) => Math.max(m, x.col + 1), 1);
    for (const x of cluster) out.set(x.id, { col: x.col, cols });
    cluster = [];
  };
  for (const it of sorted) {
    if (cluster.length > 0 && it.start >= clusterEnd) flush();
    const taken = new Set(cluster.filter((c) => c.end > it.start).map((c) => c.col));
    let col = 0;
    while (taken.has(col)) col++;
    cluster.push({ ...it, col });
    clusterEnd = cluster.length === 1 ? it.end : Math.max(clusterEnd, it.end);
  }
  flush();
  return out;
}

/** What to change on a task taken out of the schedule (a reminder needs a start time, so it goes too). */
export const clearBlockPatch = { startMin: null, endMin: null, remindMin: null } as const;
