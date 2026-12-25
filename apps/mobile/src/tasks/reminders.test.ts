import { describe, expect, it } from "vitest";
import { reconcileReminders, type Scheduled, type Scheduler } from "../reminders";
import type { Task } from "./model";
import { eveningReviews, morningSummaries, reviewTime, taskReminders } from "./reminders";

const base: Task = {
  id: "t1",
  title: "Họp sprint",
  day: "2026-11-25",
  startMin: 14 * 60,
  endMin: 15 * 60,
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
  updatedAt: 5,
};
const NOW = new Date(2026, 10, 25, 9, 0).getTime();
const body = (time: string, before: number) =>
  before === 0 ? `Bắt đầu lúc ${time}` : `${before} phút nữa · ${time}`;

describe("task reminders (P14)", () => {
  it("fires before the start, with the time in the text", () => {
    const [r] = taskReminders([base], NOW, "vi", body);
    expect(new Date(r!.at)).toEqual(new Date(2026, 10, 25, 13, 45));
    expect(r).toMatchObject({
      title: "Họp sprint",
      body: "15 phút nữa · 14:00",
      repeat: "none",
      noteId: "",
    });
  });

  it("skips what cannot fire: no reminder, passed, done, no time", () => {
    expect(taskReminders([{ ...base, remindMin: null }], NOW, "vi", body)).toEqual([]);
    expect(taskReminders([{ ...base, day: "2026-11-24" }], NOW, "vi", body)).toEqual([]);
    expect(taskReminders([{ ...base, doneDay: "2026-11-25" }], NOW, "vi", body)).toEqual([]);
    expect(
      taskReminders([{ ...base, startMin: null, endMin: null, remindMin: null }], NOW, "vi", body),
    ).toEqual([]);
  });

  it("keeps a repeating task scheduled by its time of day, and handles a reminder across midnight", () => {
    const daily = { ...base, day: "2026-11-01", repeat: "daily" as const };
    expect(taskReminders([daily], NOW, "en", body)).toHaveLength(1);
    const early = { ...base, startMin: 10, endMin: null, remindMin: 30, day: "2026-11-26" };
    const [r] = taskReminders([early], NOW, "en", body);
    expect(new Date(r!.at)).toEqual(new Date(2026, 10, 25, 23, 40));
    expect(r!.body).toBe("30 phút nữa · 12:10 AM");
  });

  it("changing a task replaces its notification and ticking it removes it", async () => {
    const scheduled: (Scheduled & { at: number })[] = [];
    let n = 0;
    const s: Scheduler = {
      schedule: (o) => {
        const notificationId = `n${++n}`;
        scheduled.push({ notificationId, reminderId: o.reminderId, at: o.at });
        return Promise.resolve(notificationId);
      },
      cancel: (id) => {
        scheduled.splice(
          scheduled.findIndex((x) => x.notificationId === id),
          1,
        );
        return Promise.resolve();
      },
      list: () =>
        Promise.resolve(
          scheduled.map(({ notificationId, reminderId }) => ({ notificationId, reminderId })),
        ),
    };
    const texts = { untitled: "?", body: "?" };
    await reconcileReminders(taskReminders([base], NOW, "vi", body), s, texts);
    expect(scheduled).toHaveLength(1);
    await reconcileReminders(taskReminders([base], NOW, "vi", body), s, texts);
    expect(scheduled).toHaveLength(1); // unchanged: nothing new
    await reconcileReminders(
      taskReminders([{ ...base, startMin: 16 * 60, endMin: null, updatedAt: 6 }], NOW, "vi", body),
      s,
      texts,
    );
    expect(scheduled).toHaveLength(1);
    expect(new Date(scheduled[0]!.at)).toEqual(new Date(2026, 10, 25, 15, 45));
    await reconcileReminders(
      taskReminders([{ ...base, doneDay: "2026-11-25" }], NOW, "vi", body),
      s,
      texts,
    );
    expect(scheduled).toHaveLength(0);
  });

  it("schedules the next occurrences of weekday and monthly tasks one by one", () => {
    const weekdays = { ...base, day: "2026-11-02", repeat: "weekdays" as const };
    const w = taskReminders([weekdays], NOW, "en", body);
    expect(w).toHaveLength(8);
    expect(w.every((r) => r.repeat === "none")).toBe(true);
    // 25 Nov 2026 is a Wednesday: the days that follow skip the weekend.
    const days = w.map((r) => new Date(r.at).getDay());
    expect(days.every((d) => d >= 1 && d <= 5)).toBe(true);
    const monthly = { ...base, day: "2026-10-31", repeat: "monthly" as const };
    const m = taskReminders([monthly], NOW, "en", body);
    expect(m.length).toBeGreaterThan(0);
    // the 31st, or the last day of a month without one
    const lastDay = (at: number) => new Date(at + 86_400_000).getDate() === 1;
    expect(m.every((r) => lastDay(r.at))).toBe(true);
    expect(m.some((r) => new Date(r.at).getDate() < 31)).toBe(true);
  });
});

describe("morning summary", () => {
  const now = new Date(2026, 10, 25, 9, 0).getTime(); // after today's 8:00
  const t = (n: number) => `${n} to do`;
  const mk = (o: Partial<Task>): Task => ({
    ...base,
    startMin: null,
    endMin: null,
    remindMin: null,
    ...o,
  });
  it("announces each coming day that has open tasks, with the first titles", () => {
    const tasks = [
      mk({ id: "a", title: "Họp", day: "2026-11-26", startMin: 600 }),
      mk({ id: "b", title: "Gọi", day: "2026-11-26" }),
      mk({ id: "c", title: "Xong", day: "2026-11-26", doneDay: "2026-11-26" }),
      mk({ id: "d", title: "Hôm nay", day: "2026-11-25" }),
    ];
    const out = morningSummaries(tasks, now, t);
    // today's 8:00 has passed; tomorrow has two open tasks
    expect(out.map((e) => [e.id, e.title, e.body])).toEqual([
      ["summary:2026-11-26:2", "2 to do", "Họp · Gọi"],
    ]);
    expect(new Date(out[0]!.at).getHours()).toBe(8);
  });
  it("skips steps and empty days", () => {
    const tasks = [mk({ id: "s", title: "bước", day: null, parentId: "a" })];
    expect(morningSummaries(tasks, now, t)).toEqual([]);
  });
});

describe("evening review", () => {
  const now = new Date(2026, 10, 25, 9, 0).getTime();
  const text = {
    title: "How did today go?",
    body: "A minute to look back.",
    weekTitle: "How was your week?",
    weekBody: "Plan the next one.",
  };
  const mk = (o: Partial<Task>): Task => ({
    ...base,
    startMin: null,
    endMin: null,
    remindMin: null,
    ...o,
  });
  it("nudges at 21:00 on days that have tasks, today included while it is still before 21:00", () => {
    const tasks = [
      mk({ id: "a", day: "2026-11-25" }),
      mk({ id: "b", day: "2026-11-27", doneDay: "2026-11-27" }),
    ];
    const out = eveningReviews(tasks, now, text);
    expect(out.map((e) => e.id)).toEqual([
      "review:2026-11-25:1260",
      "review:2026-11-27:1260",
      "review:week:2026-11-29:1260",
    ]);
    expect(new Date(out[0]!.at).getHours()).toBe(21);
  });
  it("comes at the chosen time, and a new time is a new notification", () => {
    const out = eveningReviews([mk({ id: "a", day: "2026-11-25" })], now, text, 20 * 60 + 30);
    expect(out[0]!.id).toBe("review:2026-11-25:1230");
    expect([new Date(out[0]!.at).getHours(), new Date(out[0]!.at).getMinutes()]).toEqual([20, 30]);
  });
  it("is about the week on a Sunday, when the week had any task", () => {
    const out = eveningReviews([mk({ id: "a", day: "2026-11-25" })], now, text);
    expect(out.at(-1)).toMatchObject({
      id: "review:week:2026-11-29:1260",
      title: "How was your week?",
      body: "Plan the next one.",
    });
    // nothing in the week of the Sunday: silent
    expect(eveningReviews([mk({ id: "a", day: "2026-11-20" })], now, text)).toEqual([]);
  });
  it("reads the time from the setting, 21:00 when it is missing or damaged", () => {
    expect(["1230", "0", null, "", "x", "1440", "-5"].map(reviewTime)).toEqual([
      1230, 0, 1260, 1260, 1260, 1260, 1260,
    ]);
  });
  it("is silent for an unused app and for steps", () => {
    expect(eveningReviews([], now, text)).toEqual([]);
    expect(eveningReviews([mk({ id: "s", day: "2026-11-25", parentId: "a" })], now, text)).toEqual(
      [],
    );
  });
});
