import { describe, expect, it } from "vitest";
import type { Task } from "./model";
import {
  moveItem,
  moveTo,
  nextWeek,
  planChoices,
  planWeek,
  shouldAutoPlan,
  startDay,
  startingOrder,
  weekChoices,
} from "./plan";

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

describe("moving a row to another place", () => {
  it("takes it out and puts it in, and ignores places outside the list", () => {
    expect(moveTo(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveTo(["a", "b", "c", "d"], 3, 1)).toEqual(["a", "d", "b", "c"]);
    const list = ["a", "b"];
    for (const [from, to] of [
      [0, 0],
      [-1, 0],
      [0, 2],
      [2, 0],
    ] as const)
      expect(moveTo(list, from, to)).toBe(list);
  });
});

describe("planning next week", () => {
  // 2026-12-25 is a Friday
  const today = "2026-12-25";
  const week = nextWeek(today);

  it("is Monday to Sunday of the coming week, also from a Sunday or a Monday, and over a new year", () => {
    expect(week).toEqual([
      "2026-12-28",
      "2026-12-29",
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
      "2027-01-03",
    ]);
    expect(nextWeek("2026-12-27")[0]).toBe("2026-12-28");
    expect(nextWeek("2026-12-28")[0]).toBe("2027-01-04");
  });

  const tasks = [
    T("late", { day: "2026-12-20" }),
    T("today", { day: today }),
    T("in", { day: "2026-12-30" }),
    T("after", { day: "2027-01-04" }),
    T("idea"),
    T("daily", { day: "2026-12-20", repeat: "daily" }),
    T("done", { day: "2026-12-29", doneDay: today }),
    T("ideaDone", { doneDay: today }),
    T("step", { parentId: "idea" }),
  ];

  it("offers what is open before it, on it, and without a day", () => {
    const c = weekChoices(tasks, today, week);
    expect(c.earlier.map((t) => t.id)).toEqual(["late", "today"]);
    expect(c.today.map((t) => t.id)).toEqual(["in"]);
    expect(c.someday.map((t) => t.id)).toEqual(["idea"]);
  });

  it("moves only what got another day, and tells the days before", () => {
    const moved: [string, string][] = [];
    const store = {
      updateTask: (id: string, patch: { day: string }) => moved.push([id, patch.day]),
    };
    const before = planWeek(
      store,
      tasks,
      new Map([
        ["idea", "2026-12-28"],
        ["late", "2026-12-29"],
        ["in", "2026-12-30"],
      ]),
    );
    expect(moved).toEqual([
      ["late", "2026-12-29"],
      ["idea", "2026-12-28"],
    ]);
    expect(before).toEqual([
      { id: "late", day: "2026-12-20" },
      { id: "idea", day: null },
    ]);
  });
});
