/**
 * Days and times of tasks are floating (P14): "9:00 on 2026-11-26" is 9:00 wherever the phone is.
 * These run the date helpers under several time zones, including a day that has a daylight-saving
 * change, and check that the day, the weekday and the reminder time stay what the person wrote.
 */
import { afterAll, describe, expect, it } from "vitest";
import { addDays, atMinute, isOnDay, monthGrid, toDay, weekStart } from "./dates";
import type { Task } from "./model";
import { taskReminders } from "./reminders";

const original = process.env.TZ;
afterAll(() => {
  if (original === undefined) delete process.env.TZ;
  else process.env.TZ = original;
});

const ZONES = [
  "Asia/Ho_Chi_Minh",
  "America/Los_Angeles",
  "Pacific/Auckland",
  "Europe/London",
  "UTC",
];

const task = (o: Partial<Task>): Task => ({
  id: "t",
  title: "x",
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
  ...o,
});

describe.each(ZONES)("in %s", (zone) => {
  it("keeps a day and its weekday", () => {
    process.env.TZ = zone;
    expect(toDay(new Date(2026, 10, 26, 23, 59))).toBe("2026-11-26");
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(weekStart("2026-11-26")).toBe("2026-11-23"); // Thursday → Monday
    expect(monthGrid("2026-11-26")[0]![0]).toBe("2026-10-26");
  });

  it("puts a reminder at the written local time", () => {
    process.env.TZ = zone;
    const now = new Date(2026, 10, 25, 12, 0).getTime();
    const [r] = taskReminders([task({})], now, "en", () => "");
    const at = new Date(r!.at);
    expect([at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes()]).toEqual(
      [2026, 10, 26, 8, 45],
    );
  });

  it("repeats weekdays and monthly tasks on the right local days", () => {
    process.env.TZ = zone;
    const wd = task({ repeat: "weekdays", day: "2026-11-23" });
    expect(
      ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"].map((d) => isOnDay(wd, d)),
    ).toEqual([true, false, false, true]);
    const mo = task({ repeat: "monthly", day: "2026-01-31" });
    expect(isOnDay(mo, "2026-03-31")).toBe(true);
    expect(isOnDay(mo, "2026-03-30")).toBe(false);
  });
});

describe("a daylight-saving change", () => {
  it("still counts one calendar day per step across the spring change", () => {
    process.env.TZ = "America/Los_Angeles"; // 2026-03-08 has 23 hours
    expect(addDays("2026-03-07", 1)).toBe("2026-03-08");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(toDay(atMinute("2026-03-08", 12 * 60))).toBe("2026-03-08");
    // 2:30 does not exist that day; the reminder still lands on the same date
    expect(toDay(atMinute("2026-03-08", 2 * 60 + 30))).toBe("2026-03-08");
  });
  it("and across the autumn change", () => {
    process.env.TZ = "Europe/London"; // 2026-10-25 has 25 hours
    expect(addDays("2026-10-24", 1)).toBe("2026-10-25");
    expect(addDays("2026-10-25", 1)).toBe("2026-10-26");
    expect(atMinute("2026-10-25", 23 * 60).getHours()).toBe(23);
  });
});
