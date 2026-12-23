import { describe, expect, it } from "vitest";
import { LocalStore } from "../store";
import { openNodeDb } from "../store/node-db";
import type { Task } from "./model";
import { addToDailyLog, dayReview, weekReview } from "./review";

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
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

describe("day review", () => {
  it("separates what was done that day from what is still open for it", () => {
    const r = dayReview(
      [
        T("a", { day: "2026-12-06", doneDay: "2026-12-06" }),
        T("b", { day: "2026-12-06" }),
        T("c", { day: "2026-12-01" }),
        T("d", { day: "2026-12-09" }),
        T("e", { day: null }),
        T("step", { day: "2026-12-06", parentId: "b" }),
      ],
      "2026-12-06",
    );
    expect(r.done.map((t) => t.id)).toEqual(["a"]);
    expect(r.open.map((t) => t.id)).toEqual(["b", "c"]);
  });
});

describe("week review", () => {
  const tasks = [
    T("a", { doneDay: "2026-12-06", list: "work" }),
    T("b", { doneDay: "2026-12-04", list: "work" }),
    T("c", { doneDay: "2026-12-04", list: "" }),
    T("old", { doneDay: "2026-11-20", list: "work" }),
    T("open", { list: "work" }),
  ];
  const w = weekReview(tasks, "2026-12-06");
  it("counts the seven days ending on the last", () => {
    expect(w.days).toHaveLength(7);
    expect(w.days[0]!.day).toBe("2026-11-30");
    expect(w.days[6]).toEqual({ day: "2026-12-06", done: 1 });
    expect(w.total).toBe(3);
  });
  it("finds the best day and the lists", () => {
    expect(w.best).toBe("2026-12-04");
    expect(w.byList).toEqual([
      { list: "work", done: 2 },
      { list: "", done: 1 },
    ]);
  });
  it("has no best day when nothing was done", () => {
    expect(weekReview([], "2026-12-06").best).toBeNull();
  });
});

describe("the daily log", () => {
  it("makes the note once and adds a line each time", () => {
    const store = new LocalStore(openNodeDb());
    const id = addToDailyLog(store, "2026-12-05", "slow start");
    expect(addToDailyLog(store, "2026-12-06", "better")).toBe(id);
    expect(store.listAllNotes().filter((n) => n.title === "Daily log")).toHaveLength(1);
    expect(store.getNote(id)?.title).toBe("Daily log");
  });
});

describe("repeating tasks in the review", () => {
  const habit = T("h", {
    day: "2026-12-01",
    repeat: "daily",
    list: "health",
    doneDay: "2026-12-06",
    doneDays: ["2026-12-03", "2026-12-04", "2026-12-06"],
  });

  it("counts every day it was done", () => {
    const r = weekReview([habit], "2026-12-06");
    expect(r.days.map((d) => d.done)).toEqual([0, 0, 0, 1, 1, 0, 1]);
    expect(r.total).toBe(3);
    expect(r.byList).toEqual([{ list: "health", done: 3 }]);
  });

  it("is open on a day it was not done, and done on the others", () => {
    expect(dayReview([habit], "2026-12-04").done).toHaveLength(1);
    expect(dayReview([habit], "2026-12-05").open).toHaveLength(1);
  });
});
