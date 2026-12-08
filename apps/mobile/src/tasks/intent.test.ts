import { describe, expect, it } from "vitest";
import { taskIntent, tasksFor } from "./intent";
import type { Task } from "./model";

const TODAY = "2026-12-09"; // a Wednesday

const task = (over: Partial<Task>): Task => ({
  id: over.id ?? "t",
  title: "x",
  day: null,
  startMin: null,
  endMin: null,
  remindMin: null,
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

describe("taskIntent", () => {
  it("answers questions about things to do from the task list", () => {
    expect(taskIntent("hôm nay tôi cần làm gì", TODAY)).toEqual({ kind: "today" });
    expect(taskIntent("Hom nay lam gi", TODAY)).toEqual({ kind: "today" });
    expect(taskIntent("what do I need to do today", TODAY)).toEqual({ kind: "today" });
    expect(taskIntent("ngày mai có việc gì", TODAY)).toEqual({
      kind: "day",
      day: "2026-12-10",
      word: "tomorrow",
    });
    expect(taskIntent("việc quá hạn", TODAY)).toEqual({ kind: "overdue" });
    expect(taskIntent("tuần này có task nào", TODAY)).toEqual({
      kind: "week",
      from: "2026-12-07",
      to: "2026-12-13",
      word: "this",
    });
    expect(taskIntent("tuần sau cần làm gì", TODAY)).toEqual({
      kind: "week",
      from: "2026-12-14",
      to: "2026-12-20",
      word: "next",
    });
  });

  it("does not mistake a single word for a question", () => {
    expect(taskIntent("task", TODAY)).toBeNull();
    expect(taskIntent("việc", TODAY)).toBeNull();
    expect(taskIntent("   ", TODAY)).toBeNull();
  });

  it("leaves questions about notes to the notes", () => {
    expect(taskIntent("bữa trước tôi ghi gì về thuê nhà", TODAY)).toBeNull();
    expect(taskIntent("tiền thuê nhà là bao nhiêu", TODAY)).toBeNull();
    expect(taskIntent("rent increase", TODAY)).toBeNull();
  });
});

describe("tasksFor", () => {
  const tasks = [
    task({ id: "a", title: "today late", day: TODAY, startMin: 15 * 60 }),
    task({ id: "b", title: "today early", day: TODAY, startMin: 9 * 60 }),
    task({ id: "c", title: "no time", day: TODAY }),
    task({ id: "d", title: "done today", day: TODAY, doneDay: TODAY }),
    task({ id: "e", title: "overdue", day: "2026-12-05" }),
    task({ id: "f", title: "overdue but done", day: "2026-12-05", doneDay: "2026-12-06" }),
    task({ id: "g", title: "tomorrow", day: "2026-12-10" }),
    task({ id: "h", title: "no date" }),
    task({ id: "i", title: "a step", day: TODAY, parentId: "a" }),
    task({ id: "j", title: "friday", day: "2026-12-11" }),
    task({ id: "k", title: "every day", day: "2026-12-01", repeat: "daily" }),
  ];
  const titles = (hits: { task: Task }[]) => hits.map((h) => h.task.title);

  it("shows today's open tasks and the overdue ones, in time order", () => {
    expect(titles(tasksFor({ kind: "today" }, tasks, TODAY))).toEqual([
      "overdue",
      "today early",
      "today late",
      "no time",
      "every day",
    ]);
  });

  it("shows only what is overdue", () => {
    expect(titles(tasksFor({ kind: "overdue" }, tasks, TODAY))).toEqual(["overdue"]);
  });

  it("shows tomorrow's open tasks, and yesterday's whether or not they were done", () => {
    expect(
      titles(tasksFor({ kind: "day", day: "2026-12-10", word: "tomorrow" }, tasks, TODAY)),
    ).toEqual(["tomorrow", "every day"]);
    expect(
      titles(tasksFor({ kind: "day", day: TODAY, word: "yesterday" }, tasks, TODAY)),
    ).toContain("done today");
  });

  it("shows the open tasks of a week by day", () => {
    const hits = tasksFor(
      { kind: "week", from: "2026-12-07", to: "2026-12-13", word: "this" },
      tasks,
      TODAY,
    );
    expect(titles(hits)).toEqual([
      "every day", // Monday
      "every day", // Tuesday
      "today early", // Wednesday
      "today late",
      "no time",
      "every day",
      "tomorrow", // Thursday
      "every day",
      "friday", // Friday
      "every day",
      "every day", // Saturday
      "every day", // Sunday
    ]);
    expect(hits[0]?.day).toBe("2026-12-07");
  });
});
