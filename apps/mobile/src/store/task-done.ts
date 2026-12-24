/**
 * The days a repeating task was completed. A task keeps only its last day (`doneDay`, which older apps
 * and the server's reminders read); the whole history is here, one row per task and day, synced as items
 * of kind "done". The item's id comes from the task and the day, so a day ticked on two devices is one
 * item and unticking it anywhere removes it everywhere. The rows of a deleted task stay (undo brings the
 * task back with its history).
 */
import type { StoreContext } from "./context";
import { recordItem } from "./items";

/** The id of the "done" item of a task and a day (the server checks the same rule). */
export function doneId(taskId: string, day: string): string {
  return taskId.slice(0, -8) + day.replaceAll("-", "");
}

/** The days a task was completed, oldest first. */
export function doneDaysOf(ctx: StoreContext, taskId: string): string[] {
  return ctx.db
    .all<{ day: string }>(
      "SELECT day FROM task_done WHERE space = ? AND task_id = ? ORDER BY day",
      ctx.space,
      taskId,
    )
    .map((r) => r.day);
}

/**
 * The days of every task, oldest first. One row per task crosses from the database, not one per day:
 * years of a daily task are thousands of days, read again after every change of a task.
 */
export function allDoneDays(ctx: StoreContext): Map<string, string[]> {
  return new Map(
    ctx.db
      .all<{ task_id: string; days: string }>(
        "SELECT task_id, group_concat(day) AS days FROM task_done WHERE space = ? GROUP BY task_id",
        ctx.space,
      )
      .map((r) => [r.task_id, r.days.split(",").sort()]),
  );
}

export function addDoneDay(ctx: StoreContext, taskId: string, day: string): void {
  if (insertDone(ctx, taskId, day)) recordItem(ctx, "done", doneId(taskId, day));
}

export function removeDoneDay(ctx: StoreContext, taskId: string, day: string): void {
  if (deleteDone(ctx, doneId(taskId, day))) recordItem(ctx, "done", doneId(taskId, day));
}

/** Adds the row only (it came from the server, which has it already). */
export function insertDone(ctx: StoreContext, taskId: string, day: string): boolean {
  return (
    ctx.db.run(
      "INSERT OR IGNORE INTO task_done (space, id, task_id, day) VALUES (?, ?, ?, ?)",
      ctx.space,
      doneId(taskId, day),
      taskId,
      day,
    ).changes > 0
  );
}

export function deleteDone(ctx: StoreContext, id: string): boolean {
  return ctx.db.run("DELETE FROM task_done WHERE space = ? AND id = ?", ctx.space, id).changes > 0;
}
