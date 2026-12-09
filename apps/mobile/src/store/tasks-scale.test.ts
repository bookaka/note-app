/** Thousands of tasks: the store and the day lists stay fast enough to run on every change (P14). */
import { describe, expect, it } from "vitest";
import { LocalStore } from ".";
import { openNodeDb } from "./node-db";
import { counts, progress, todayGroups, upcomingGroups } from "../tasks/groups";
import { effectiveTasks } from "../tasks/link";
import { morningSummaries, taskReminders } from "../tasks/reminders";

const NOW = Date.UTC(2026, 10, 25, 3);
const TODAY = "2026-11-25";

describe("tasks at scale", () => {
  it("handles 5000 tasks and their steps within a budget", () => {
    const db = openNodeDb();
    const s = new LocalStore(db, { now: () => NOW });
    const make = performance.now();
    db.tx(() => {
      for (let i = 0; i < 5000; i++) {
        const day = `2026-11-${String(1 + (i % 28)).padStart(2, "0")}`;
        const t = s.createTask({
          title: `Việc số ${i}`,
          day,
          startMin: i % 3 === 0 ? 480 + (i % 600) : null,
          remindMin: i % 3 === 0 ? 15 : null,
          repeat: i % 50 === 0 ? "weekdays" : "none",
          list: `Danh sách ${i % 7}`,
        });
        if (i % 10 === 0) s.createTask({ title: `bước ${i}`, parentId: t.id });
      }
    });
    const created = performance.now() - make;

    const t0 = performance.now();
    const tasks = effectiveTasks(s, s.listTasks(), TODAY);
    const groups = todayGroups(tasks, TODAY);
    counts(tasks, TODAY);
    progress(tasks, TODAY);
    upcomingGroups(tasks, TODAY);
    taskReminders(tasks, NOW, "vi", () => "");
    morningSummaries(tasks, NOW, (n) => String(n));
    const screen = performance.now() - t0;

    expect(tasks).toHaveLength(5000); // steps are not in the lists
    expect(groups.length).toBeGreaterThan(0);
    expect(s.subtasksOf(tasks[0]!.id).length).toBeLessThanOrEqual(1);
    // generous: the point is to catch something quadratic, not to time the machine
    expect(created).toBeLessThan(15_000);
    expect(screen).toBeLessThan(3_000);
  });
});
