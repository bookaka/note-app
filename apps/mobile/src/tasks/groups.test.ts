import { describe, expect, it } from "vitest";
import { counts, nextToday, noDateGroups, progress, todayGroups, upcomingGroups } from "./groups";
import { addMonths, isDoneOn, isOnDay, monthGrid, rangeLabel, timeLabel, weekStart } from "./dates";
import { relativeDay, startsIn } from "./format";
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
  parentId: null,
  order: null,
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

  it("reaches weekdays only, and the same day of every month", () => {
    const weekdays = task({ day: "2026-11-02", repeat: "weekdays" });
    expect(isOnDay(weekdays, "2026-11-25")).toBe(true); // a Wednesday
    expect(isOnDay(weekdays, "2026-11-28")).toBe(false); // a Saturday
    expect(isOnDay(weekdays, "2026-10-30")).toBe(false); // before it started
    const monthly = task({ day: "2026-10-25", repeat: "monthly" });
    expect(isOnDay(monthly, "2026-11-25")).toBe(true);
    expect(isOnDay(monthly, "2026-11-24")).toBe(false);
    expect(isOnDay(monthly, "2026-09-25")).toBe(false);
  });

  it("gives a monthly task on the 31st to the last day of shorter months", () => {
    const t = task({ day: "2027-01-31", repeat: "monthly" });
    const on = ["2027-02-28", "2027-03-31", "2027-04-30", "2028-02-29"];
    expect(on.map((d) => isOnDay(t, d))).toEqual(on.map(() => true));
    const off = ["2027-02-27", "2027-03-28", "2027-03-30", "2028-02-28"];
    expect(off.map((d) => isOnDay(t, d))).toEqual(off.map(() => false));
  });

  it("says a wait in minutes, then in hours", () => {
    expect(startsIn(45)).toEqual({ key: "startsIn", vars: { n: 45 } });
    expect(startsIn(480)).toEqual({ key: "startsInHours", vars: { h: 8 } });
    expect(startsIn(95)).toEqual({ key: "startsInHoursMin", vars: { h: 1, n: 35 } });
    expect(startsIn(-3)).toEqual({ key: "startsIn", vars: { n: 0 } });
  });

  it("says the year of a day far away", () => {
    expect(relativeDay("en", "2026-12-09", TODAY)).toBe("Wednesday, 12/9");
    expect(relativeDay("vi", "2027-10-04", TODAY)).toBe("Thứ Hai, 4/10/2027");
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
      ["day:2027-03-01", ["far"]], // however far away: it shows nowhere else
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

describe("month calendar", () => {
  it("moves by months and keeps to the end of a short month", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-03-15", -3)).toBe("2025-12-15");
    expect(addMonths("2026-11-25", 2)).toBe("2027-01-25");
  });
  it("lays the month out in Monday-first weeks", () => {
    const g = monthGrid("2026-11-25");
    expect(g[0]![0]).toBe("2026-10-26"); // 1 Nov 2026 is a Sunday
    expect(g.at(-1)![0]).toBe("2026-11-30"); // the last row starts on the 30th
    expect(g.every((w) => w.length === 7)).toBe(true);
    expect(g).toHaveLength(6);
    expect(monthGrid("2026-02-10")).toHaveLength(5);
  });
});

describe("manual order", () => {
  it("puts tasks without a time in the order the person gave, after those with a time", () => {
    const t1 = task({ id: "x1", order: 2 });
    const t2 = task({ id: "x2", order: 0 });
    const t3 = task({ id: "x3", order: 1 });
    const timed = task({ id: "x4", startMin: 9 * 60 });
    const [any, morning] = [todayGroups([t1, t2, t3], TODAY)[0]!, todayGroups([timed], TODAY)[0]!];
    expect(any.tasks.map((x) => x.id)).toEqual(["x2", "x3", "x1"]);
    expect(morning.key).toBe("morning");
  });
});
