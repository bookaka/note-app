import { describe, expect, it } from "vitest";
import { counts, nextToday, noDateGroups, progress, todayGroups, upcomingGroups } from "./groups";
import { isDoneOn, isOnDay, rangeLabel, timeLabel, weekStart } from "./dates";
import { validTask, type Task } from "./model";

const TODAY = "2026-11-25";
let n = 0;
const task = (o: Partial<Task>): Task => ({
  id: `t${++n}`,
  title: "x",
  day: TODAY,
  startMin: null,
  endMin: null,
  remindMin: null,
  repeat: "none",
  list: "",
  priority: false,
  doneDay: null,
  noteId: null,
  itemKey: null,
  createdAt: n,
  updatedAt: n,
  ...o,
});

describe("grouping tasks (P14)", () => {
  it("puts today's tasks in overdue, anytime and parts of the day, done ones last", () => {
    const tasks = [
      task({ id: "late", day: "2026-11-24" }),
      task({ id: "eve", startMin: 20 * 60 }),
      task({ id: "morn", startMin: 8 * 60 }),
      task({ id: "aft2", startMin: 16 * 60 }),
      task({ id: "aft1", startMin: 14 * 60 }),
      task({ id: "any" }),
      task({ id: "ok", doneDay: TODAY }),
      task({ id: "tomorrow", day: "2026-11-26" }),
      task({ id: "someday", day: null }),
    ];
    const g = todayGroups(tasks, TODAY);
    expect(g.map((x) => [x.key, x.tasks.map((t) => t.id)])).toEqual([
      ["overdue", ["late"]],
      ["anytime", ["any"]],
      ["morning", ["morn"]],
      ["afternoon", ["aft1", "aft2"]],
      ["evening", ["eve"]],
      ["done", ["ok"]],
    ]);
    expect(progress(tasks, TODAY)).toEqual({ done: 1, total: 7 });
    expect(counts(tasks, TODAY)).toEqual({ today: 6, upcoming: 1, nodate: 1 });
  });

  it("a finished overdue task is not overdue any more", () => {
    const g = todayGroups([task({ day: "2026-11-20", doneDay: "2026-11-24" })], TODAY);
    expect(g).toEqual([]);
  });

  it("shows repeats on the days they reach, done per day", () => {
    const daily = task({
      day: "2026-11-20",
      repeat: "daily",
      startMin: 360,
      doneDay: "2026-11-24",
    });
    expect(isOnDay(daily, TODAY)).toBe(true);
    expect(isDoneOn(daily, TODAY)).toBe(false); // done yesterday, not today
    expect(isDoneOn(daily, "2026-11-24")).toBe(true);
    const weekly = task({ day: "2026-11-18", repeat: "weekly" }); // a Wednesday
    expect(isOnDay(weekly, TODAY)).toBe(true);
    expect(isOnDay(weekly, "2026-11-26")).toBe(false);
    expect(isOnDay(weekly, "2026-11-11")).toBe(false); // before it started
    expect(todayGroups([daily], TODAY)[0]!.key).toBe("morning");
  });

  it("lists upcoming tasks by day and no-date tasks open first", () => {
    const tasks = [
      task({ id: "b", day: "2026-11-28" }),
      task({ id: "a", day: "2026-11-26", startMin: 600 }),
      task({ id: "a0", day: "2026-11-26", startMin: 480 }),
      task({ id: "far", day: "2027-03-01" }),
      task({ id: "n1", day: null }),
      task({ id: "n2", day: null, doneDay: TODAY }),
    ];
    expect(upcomingGroups(tasks, TODAY).map((g) => [g.key, g.tasks.map((t) => t.id)])).toEqual([
      ["day:2026-11-26", ["a0", "a"]],
      ["day:2026-11-28", ["b"]],
    ]);
    expect(noDateGroups(tasks).map((g) => [g.key, g.tasks.map((t) => t.id)])).toEqual([
      ["nodate", ["n1"]],
      ["done", ["n2"]],
    ]);
  });

  it("finds the next task later today", () => {
    const tasks = [
      task({ id: "p", startMin: 600 }),
      task({ id: "q", startMin: 840 }),
      task({ id: "r", startMin: 900, doneDay: TODAY }),
    ];
    expect(nextToday(tasks, TODAY, 700)?.id).toBe("q");
    expect(nextToday(tasks, TODAY, 1000)).toBeUndefined();
  });

  it("formats times and ranges in both languages", () => {
    expect(timeLabel(870, "vi")).toBe("14:30");
    expect(timeLabel(870, "en")).toBe("2:30 PM");
    expect(timeLabel(0, "en")).toBe("12:00 AM");
    expect(rangeLabel({ startMin: 840, endMin: 900 }, "vi")).toBe("14:00 – 15:00");
    expect(rangeLabel({ startMin: 840, endMin: null }, "en")).toBe("2:00 PM");
    expect(rangeLabel({ startMin: null, endMin: null }, "en")).toBe("");
    expect(weekStart("2026-11-25")).toBe("2026-11-23");
    expect(weekStart("2026-11-29")).toBe("2026-11-23");
  });

  it("validates a task the way the server does", () => {
    const ok = { title: "a", day: TODAY, startMin: 540, endMin: 600, remindMin: 15, list: "" };
    expect(validTask(ok)).toBe(true);
    expect(validTask({ ...ok, title: "  " })).toBe(false);
    expect(validTask({ ...ok, endMin: 540 })).toBe(false);
    expect(validTask({ ...ok, day: null })).toBe(false);
    expect(validTask({ ...ok, startMin: null, endMin: null })).toBe(false); // a reminder needs a start
    expect(validTask({ ...ok, startMin: null, endMin: 600, remindMin: null })).toBe(false);
    expect(validTask({ ...ok, startMin: 1500 })).toBe(false);
    expect(validTask({ ...ok, day: "2026-02-30" })).toBe(false);
    expect(
      validTask({ title: "a", day: null, startMin: null, endMin: null, remindMin: null, list: "" }),
    ).toBe(true);
  });
});
