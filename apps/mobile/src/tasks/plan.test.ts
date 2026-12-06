import { describe, expect, it } from "vitest";
import type { Task } from "./model";
import { moveItem, planChoices, shouldAutoPlan, startDay, startingOrder } from "./plan";

const T = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  title: id,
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
  createdAt: Number(id.replace(/\D/g, "")) || 0,
  updatedAt: 0,
  ...over,
});

describe("plan choices", () => {
  const today = "2026-12-06";
  const tasks = [
    T("a1", { day: "2026-12-04" }),
    T("a2", { day: "2026-12-01" }),
    T("done", { day: "2026-12-04", doneDay: "2026-12-04" }),
    T("step", { day: null, parentId: "a1" }),
    T("rep", { day: "2026-12-04", repeat: "daily" }),
    T("t1", { day: today, startMin: 600 }),
    T("t2", { day: today }),
    T("s1"),
    T("s2", { order: 0 }),
    T("later", { day: "2026-12-20" }),
  ];
  const c = planChoices(tasks, today);
  it("lists earlier open one-off tasks, oldest first", () => {
    expect(c.earlier.map((t) => t.id)).toEqual(["a2", "a1"]);
  });
  it("lists what is already today, timed ones first", () => {
    expect(c.today.map((t) => t.id)).toEqual(["t1", "t2"]);
  });
  it("lists the tasks with no day, steps and repeating ones left out, placed ones first", () => {
    expect(c.someday.map((t) => t.id)).toEqual(["s2", "s1"]);
  });
});

describe("starting the day", () => {
  it("puts timed tasks first, by time, and keeps the picked order for the rest", () => {
    const o = startingOrder([T("x"), T("y", { startMin: 900 }), T("z", { startMin: 540 })]);
    expect(o.map((t) => t.id)).toEqual(["z", "y", "x"]);
  });
  it("moves the tasks to today and orders those without a time", () => {
    const calls: string[] = [];
    const store = {
      updateTask: (id: string, p: { day: string }) => calls.push(`${id}:${p.day}`),
      reorderTasks: (ids: string[]) => calls.push(`order:${ids.join(",")}`),
    };
    const before = startDay(
      store,
      [T("a", { day: "2026-12-01" }), T("b", { startMin: 600, day: "2026-12-06" }), T("c")],
      "2026-12-06",
    );
    expect(calls).toEqual(["a:2026-12-06", "c:2026-12-06", "order:a,c"]);
    expect(before).toEqual([
      { id: "a", day: "2026-12-01" },
      { id: "b", day: "2026-12-06" },
      { id: "c", day: null },
    ]);
  });
  it("moves an item up or down, and stays put at the ends", () => {
    expect(moveItem([1, 2, 3], 1, -1)).toEqual([2, 1, 3]);
    expect(moveItem([1, 2, 3], 2, 1)).toEqual([1, 2, 3]);
  });
});

describe("opening the plan by itself", () => {
  const some = { earlier: [T("a")], today: [], someday: [] };
  const base = {
    setting: null,
    lastPlanned: "2026-12-05",
    today: "2026-12-06",
    nowMin: 8 * 60,
    choices: some,
  };
  it("opens on the first look of the day when there is something to choose from", () => {
    expect(shouldAutoPlan(base)).toBe(true);
  });
  it("does not open twice, when turned off, before 4:00, or with nothing to choose", () => {
    expect(shouldAutoPlan({ ...base, lastPlanned: "2026-12-06" })).toBe(false);
    expect(shouldAutoPlan({ ...base, setting: "off" })).toBe(false);
    expect(shouldAutoPlan({ ...base, nowMin: 3 * 60 })).toBe(false);
    expect(
      shouldAutoPlan({ ...base, choices: { earlier: [], today: [T("t")], someday: [] } }),
    ).toBe(false);
  });
});
