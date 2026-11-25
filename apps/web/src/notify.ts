/**
 * Reminders in the browser: while the page is open, a notification appears when a task's reminder
 * time comes (a start time minus its reminder). The page has to be open (a service worker cannot
 * wake a closed page without a push server), so this is an extra, not a promise.
 */
import { useEffect } from "react";
import { useStore } from "../../mobile/src/store/provider";
import { atMinute, isDoneOn, isOnDay, toDay } from "../../mobile/src/tasks/dates";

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
      const now = new Date();
      const today = toDay(now);
      const fired = firedToday();
      let changed = false;
      for (const task of store.listTasks()) {
        if (task.startMin === null || task.remindMin === null || task.parentId !== null) continue;
        if (!isOnDay(task, today) || isDoneOn(task, today)) continue;
        const due = atMinute(today, task.startMin - task.remindMin).getTime();
        const key = `${task.id}:${today}`;
        // within the last 5 minutes only, so opening the page late does not replay the morning
        if (now.getTime() >= due && now.getTime() - due < 5 * 60_000 && !fired.has(key)) {
          fired.add(key);
          changed = true;
          new Notification(task.title, { tag: key });
        }
      }
      if (changed) remember(fired);
    };
    check();
    const id = setInterval(check, 20_000);
    return () => clearInterval(id);
  }, [store]);
}
