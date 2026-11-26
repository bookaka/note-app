import { describe, expect, it } from "vitest";
import type { Task } from "../../mobile/src/tasks/model";
import { dueReminders } from "./reminders-due";

const task = (over: Partial<Task>): Task => ({
  id: "t1",
  title: "Meeting",
  day: "2026-11-26",
  startMin: 9 * 60,
  endMin: null,
  remindMin: 15,
  repeat: "none",
  list: "",
  priority: false,
  doneDay: null,
  noteId: null,
  itemKey: null,
  parentId: null,
  order: null,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});
const at = (h: number, m: number) => new Date(2026, 10, 26, h, m);

describe("browser reminders", () => {
  it("is due from the reminder time for five minutes, once", () => {
    const tasks = [task({})];
    expect(dueReminders(tasks, at(8, 44), new Set())).toHaveLength(0);
    expect(dueReminders(tasks, at(8, 45), new Set()).map((d) => d.task.id)).toEqual(["t1"]);
    expect(dueReminders(tasks, at(8, 49), new Set())).toHaveLength(1);
    expect(dueReminders(tasks, at(8, 51), new Set())).toHaveLength(0);
    expect(dueReminders(tasks, at(8, 46), new Set(["t1:2026-11-26"]))).toHaveLength(0);
  });

  it("skips done tasks, steps, tasks without a reminder or on another day", () => {
    const now = at(8, 46);
    expect(dueReminders([task({ doneDay: "2026-11-26" })], now, new Set())).toHaveLength(0);
    expect(dueReminders([task({ parentId: "p" })], now, new Set())).toHaveLength(0);
    expect(dueReminders([task({ remindMin: null })], now, new Set())).toHaveLength(0);
    expect(dueReminders([task({ day: "2026-11-27" })], now, new Set())).toHaveLength(0);
  });

  it("a repeating task is due on its days", () => {
    const daily = task({ repeat: "daily", day: "2026-11-20" });
    expect(dueReminders([daily], at(8, 46), new Set())).toHaveLength(1);
  });
});
