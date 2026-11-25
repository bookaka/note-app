import { describe, expect, it } from "vitest";
import { reconcileReminders, type Scheduled, type Scheduler } from "../reminders";
import type { Task } from "./model";
import { taskReminders } from "./reminders";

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
});
