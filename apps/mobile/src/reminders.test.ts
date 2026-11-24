import { describe, expect, it } from "vitest";
import { LocalStore } from "./store";
import { ReminderInPastError } from "./store/reminders";
import { openNodeDb } from "./store/node-db";
import { presetTimes, reconcileReminders, type Scheduled, type Scheduler } from "./reminders";

function fakeScheduler() {
  const scheduled: (Scheduled & { at: number; title: string })[] = [];
  let n = 0;
  const s: Scheduler = {
    schedule: (o) => {
      const notificationId = `n${++n}`;
      scheduled.push({ notificationId, reminderId: o.reminderId, at: o.at, title: o.title });
      return Promise.resolve(notificationId);
    },
    cancel: (id) => {
      const i = scheduled.findIndex((x) => x.notificationId === id);
      if (i >= 0) scheduled.splice(i, 1);
      return Promise.resolve();
    },
    list: () =>
      Promise.resolve(
        scheduled.map(({ notificationId, reminderId }) => ({ notificationId, reminderId })),
      ),
  };
  return { s, scheduled };
}

const NOW = Date.UTC(2026, 10, 24, 3);
const texts = { untitled: "Untitled", body: "Reminder" };

describe("reminders (P10)", () => {
  it("schedules what is missing, once, and cancels what has no row any more", async () => {
    const store = new LocalStore(openNodeDb(), { now: () => NOW });
    const a = store.createNote({ title: "Đi chợ" });
    const b = store.createNote({ title: "" });
    const ra = store.addReminder({ noteId: a.id, at: NOW + 3_600_000, repeat: "none" });
    store.addReminder({ noteId: b.id, at: NOW + 7_200_000, repeat: "daily" });
    const f = fakeScheduler();
    expect(await reconcileReminders(store.activeReminders(), f.s, texts)).toEqual({
      scheduled: 2,
      cancelled: 0,
    });
    expect(f.scheduled.map((x) => x.title).sort()).toEqual(["Untitled", "Đi chợ"]);
    // Running again changes nothing.
    expect(await reconcileReminders(store.activeReminders(), f.s, texts)).toEqual({
      scheduled: 0,
      cancelled: 0,
    });
    // Removing one cancels it.
    store.removeReminder(ra.id);
    expect(await reconcileReminders(store.activeReminders(), f.s, texts)).toEqual({
      scheduled: 0,
      cancelled: 1,
    });
  });

  it("never reminds about a note in the trash or gone, and restores with the note", async () => {
    const store = new LocalStore(openNodeDb(), { now: () => NOW });
    const n = store.createNote({ title: "x" });
    store.addReminder({ noteId: n.id, at: NOW + 60_000, repeat: "weekly" });
    const f = fakeScheduler();
    await reconcileReminders(store.activeReminders(), f.s, texts);
    store.deleteNote(n.id);
    await reconcileReminders(store.activeReminders(), f.s, texts);
    expect(f.scheduled).toHaveLength(0);
    store.restoreNote(n.id);
    await reconcileReminders(store.activeReminders(), f.s, texts);
    expect(f.scheduled).toHaveLength(1);
    store.purgeNote(n.id);
    await reconcileReminders(store.activeReminders(), f.s, texts);
    expect(f.scheduled).toHaveLength(0);
    expect(store.noteReminders(n.id)).toEqual([]);
  });

  it("refuses a one-off time in the past and drops one-off reminders that have passed", () => {
    let now = NOW;
    const store = new LocalStore(openNodeDb(), { now: () => now });
    const n = store.createNote({ title: "x" });
    expect(() => store.addReminder({ noteId: n.id, at: NOW - 1, repeat: "none" })).toThrow(
      ReminderInPastError,
    );
    store.addReminder({ noteId: n.id, at: NOW + 1000, repeat: "none" });
    store.addReminder({ noteId: n.id, at: NOW + 1000, repeat: "daily" });
    now = NOW + 2000;
    expect(store.activeReminders().map((r) => r.repeat)).toEqual(["daily"]);
  });

  it("offers sensible preset times", () => {
    const morning = new Date(2026, 10, 24, 9, 30); // a Tuesday 09:30 local
    const keys = presetTimes(morning).map((p) => p.key);
    expect(keys).toEqual(["inOneHour", "tonight", "tomorrowMorning", "nextMonday"]);
    const late = new Date(2026, 10, 24, 19, 50);
    expect(presetTimes(late).map((p) => p.key)).not.toContain("tonight");
    const monday = presetTimes(morning).find((p) => p.key === "nextMonday")!.at;
    expect(monday.getDay()).toBe(1);
    expect(monday.getHours()).toBe(8);
    expect(monday.getTime()).toBeGreaterThan(morning.getTime());
  });
});
