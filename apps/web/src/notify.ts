/**
 * Reminders in the browser: while the page is open, a notification appears when a task's reminder
 * time comes (a start time minus its reminder). The page has to be open (a service worker cannot
 * wake a closed page without a push server), so this is an extra, not a promise.
 */
import { useEffect } from "react";
import { useStore } from "../../mobile/src/store/provider";
import { resolveLanguage, translate } from "../../mobile/src/i18n";
import { addDays, isDoneOn, isOnDay, rangeLabel, toDay } from "../../mobile/src/tasks/dates";
import { relativeDay } from "../../mobile/src/tasks/format";
import { dueReminders } from "./reminders-due";

const FIRED = "note.fired";

export function notificationsState(): "unsupported" | "granted" | "denied" | "default" {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

export function askNotifications(): Promise<unknown> {
  return typeof Notification === "undefined" ? Promise.resolve() : Notification.requestPermission();
}

function firedKeys(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(FIRED) ?? "{}") as {
      keys?: string[];
    };
    // each key ends with its task's day: those of past days are not needed any more (yesterday's
    // are kept, for a reminder that came just before midnight)
    const since = addDays(toDay(new Date()), -1);
    return new Set((raw.keys ?? []).filter((k) => k.slice(-10) >= since));
  } catch {
    return new Set();
  }
}

function remember(keys: Set<string>): void {
  try {
    localStorage.setItem(FIRED, JSON.stringify({ keys: [...keys] }));
  } catch {
    // storage is full or blocked: a reminder may then show twice, which is acceptable
  }
}

const MORNING = "note.morning";
const MORNING_HOUR = 8;

export function useReminders(): void {
  const store = useStore();
  useEffect(() => {
    const check = () => {
      if (notificationsState() !== "granted") return;
      // Once a day, from 8:00: how many things there are to do (unless turned off in Settings).
      const now = new Date();
      if (
        now.getHours() >= MORNING_HOUR &&
        localStorage.getItem(MORNING) !== toDay(now) &&
        store.getSetting("morningSummary") !== "off"
      ) {
        const open = store
          .listTasks()
          .filter(
            (x) => x.parentId === null && isOnDay(x, toDay(now)) && !isDoneOn(x, toDay(now)),
          ).length;
        localStorage.setItem(MORNING, toDay(now));
        if (open > 0)
          new Notification(
            translate(resolveLang(store.getSetting("language")), "webMorning", { n: open }),
            { tag: "morning" },
          );
      }
      const fired = firedKeys();
      const due = dueReminders(store.listTasks(), new Date(), fired);
      for (const d of due) {
        fired.add(d.key);
        const lang = resolveLang(store.getSetting("language"));
        new Notification(d.task.title, {
          tag: d.key,
          body: [
            d.day === toDay(now) ? "" : relativeDay(lang, d.day, toDay(now)),
            rangeLabel(d.task, lang),
          ]
            .filter(Boolean)
            .join(", "),
        });
      }
      if (due.length > 0) remember(fired);
    };
    check();
    const id = setInterval(check, 20_000);
    return () => clearInterval(id);
  }, [store]);
}

function resolveLang(setting: string | null) {
  return resolveLanguage(setting, [...navigator.languages]);
}
