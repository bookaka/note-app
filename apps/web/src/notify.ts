/**
 * Reminders in the browser: while the page is open, a notification appears when a task's reminder
 * time comes (a start time minus its reminder). The page has to be open (a service worker cannot
 * wake a closed page without a push server), so this is an extra, not a promise.
 */
import { useEffect } from "react";
import { useStore } from "../../mobile/src/store/provider";
import { toDay } from "../../mobile/src/tasks/dates";
import { dueReminders } from "./reminders-due";

const FIRED = "note.fired";

export function notificationsState(): "unsupported" | "granted" | "denied" | "default" {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

export function askNotifications(): Promise<unknown> {
  return typeof Notification === "undefined" ? Promise.resolve() : Notification.requestPermission();
}

function firedToday(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(FIRED) ?? "{}") as {
      day?: string;
      keys?: string[];
    };
    return raw.day === toDay(new Date()) ? new Set(raw.keys ?? []) : new Set();
  } catch {
    return new Set();
  }
}

function remember(keys: Set<string>): void {
  try {
    localStorage.setItem(FIRED, JSON.stringify({ day: toDay(new Date()), keys: [...keys] }));
  } catch {
    // storage is full or blocked: a reminder may then show twice, which is acceptable
  }
}

export function useReminders(): void {
  const store = useStore();
  useEffect(() => {
    const check = () => {
      if (notificationsState() !== "granted") return;
      const fired = firedToday();
      const due = dueReminders(store.listTasks(), new Date(), fired);
      for (const d of due) {
        fired.add(d.key);
        new Notification(d.task.title, { tag: d.key });
      }
      if (due.length > 0) remember(fired);
    };
    check();
    const id = setInterval(check, 20_000);
    return () => clearInterval(id);
  }, [store]);
}
