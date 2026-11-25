/**
 * Reminders as local notifications (P10). reconcileReminders makes the phone's scheduled
 * notifications match the reminder rows exactly: it schedules what is missing and cancels what has
 * no row any more (the note was deleted, purged, revoked, or the account signed out). It runs at
 * start, after every sync pass and after every reminder change, so nothing is ever announced about a
 * note that is gone. The scheduler is an interface: expo-notifications in the app, a fake in tests.
 */
import type { Reminder, Repeat } from "./store/reminders";

export interface Scheduled {
  notificationId: string;
  reminderId: string;
}

export interface Scheduler {
  /** Schedules one reminder; returns the notification id. */
  schedule(o: {
    reminderId: string;
    noteId: string;
    title: string;
    body: string;
    at: number;
    repeat: Repeat;
  }): Promise<string>;
  cancel(notificationId: string): Promise<void>;
  /** The reminder notifications this app has scheduled. */
  list(): Promise<Scheduled[]>;
}

/** What to schedule: a note reminder, or (P14) a task's reminder with its own text. */
export type ReminderEntry = Pick<Reminder, "id" | "noteId" | "at" | "repeat"> & {
  title: string;
  body?: string;
};

export async function reconcileReminders(
  reminders: ReminderEntry[],
  scheduler: Scheduler,
  texts: { untitled: string; body: string },
): Promise<{ scheduled: number; cancelled: number }> {
  const wanted = new Map(reminders.map((r) => [r.id, r]));
  const existing = await scheduler.list();
  let cancelled = 0;
  const have = new Set<string>();
  for (const s of existing) {
    if (!wanted.has(s.reminderId) || have.has(s.reminderId)) {
      await scheduler.cancel(s.notificationId);
      cancelled++;
    } else {
      have.add(s.reminderId);
    }
  }
  let scheduled = 0;
  for (const r of reminders) {
    if (have.has(r.id)) continue;
    await scheduler.schedule({
      reminderId: r.id,
      noteId: r.noteId,
      title: r.title.trim() || texts.untitled,
      body: r.body ?? texts.body,
      at: r.at,
      repeat: r.repeat,
    });
    scheduled++;
  }
  return { scheduled, cancelled };
}

/** Preset times offered in the reminder sheet, in the device's local time. */
export function presetTimes(
  now: Date,
): { key: "inOneHour" | "tonight" | "tomorrowMorning" | "nextMonday"; at: Date }[] {
  const out: { key: "inOneHour" | "tonight" | "tomorrowMorning" | "nextMonday"; at: Date }[] = [];
  out.push({ key: "inOneHour", at: new Date(now.getTime() + 60 * 60 * 1000) });
  const tonight = new Date(now);
  tonight.setHours(20, 0, 0, 0);
  if (tonight.getTime() > now.getTime() + 15 * 60 * 1000) out.push({ key: "tonight", at: tonight });
  const morning = new Date(now);
  morning.setDate(morning.getDate() + 1);
  morning.setHours(8, 0, 0, 0);
  out.push({ key: "tomorrowMorning", at: morning });
  const monday = new Date(now);
  monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7 || 7));
  monday.setHours(8, 0, 0, 0);
  out.push({ key: "nextMonday", at: monday });
  return out;
}
