/**
 * Device-side extras that follow the local store (P10): reminders are reconciled with the phone's
 * scheduled notifications, and the home-screen widgets get a fresh to-do snapshot. Both run shortly
 * after the store changes (a sync pass, an edit, a sign-out) and at start. A tapped reminder opens
 * its note.
 */
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";
import { expoScheduler, noteOfResponse } from "./expo-reminders";
import { systemRecognizer } from "./expo-ocr";
import { runOcr } from "./ocr";
import { reconcileReminders } from "./reminders";
import { toDay } from "./tasks/dates";
import { effectiveTasks } from "./tasks/link";
import { taskReminders } from "./tasks/reminders";
import { useStore, useT } from "./store/provider";
import { buildSnapshot } from "./widget-data";
import { applyWidgetCheck } from "./widget-actions";
import { publishSnapshot, takeQueuedChecks } from "./widgets/publish";

const DEBOUNCE_MS = 1500;

export function DeviceExtras() {
  const store = useStore();
  const { t, lang } = useT();

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;
    let again = false;
    const run = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        // P12: to-dos checked on the iOS widget while the app was not running.
        for (const c of takeQueuedChecks()) applyWidgetCheck(store, c);
        // Note reminders (P10) and the reminders of tasks (P14), in one pass.
        const now = Date.now();
        const tasks = effectiveTasks(store, store.listTasks(), toDay(new Date(now)));
        await reconcileReminders(
          [
            ...store.activeReminders(),
            ...taskReminders(tasks, now, lang, (time) => t("taskStartsAt", { time })),
          ],
          expoScheduler,
          { untitled: t("untitled"), body: t("reminderBody") },
        ).catch((e: unknown) => console.warn(`reminders: ${e instanceof Error ? e.name : ""}`));
        const snapshot = buildSnapshot(
          store.widgetNotes(),
          (id) => store.loadBody(id),
          Date.now(),
          {
            title: t("widgetTitle"),
            empty: t("widgetEmpty"),
            more: t("widgetMore"),
          },
          store.space,
        );
        await publishSnapshot(snapshot).catch((e: unknown) =>
          console.warn(`widget: ${e instanceof Error ? e.name : ""}`),
        );
        // P12: read the text of new images (a few at a time; their store change runs this again).
        await runOcr(store, systemRecognizer).catch((e: unknown) =>
          console.warn(`ocr: ${e instanceof Error ? e.name : ""}`),
        );
      } finally {
        running = false;
        if (again) {
          again = false;
          void run();
        }
      }
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void run(), DEBOUNCE_MS);
    };
    void run();
    const off = store.subscribe(schedule);
    // Back from the background: the iOS widget may have queued taps meanwhile.
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") schedule();
    });
    return () => {
      off();
      sub.remove();
      if (timer) clearTimeout(timer);
    };
  }, [store, t, lang]);

  // A tapped reminder opens its note (also when the tap started the app).
  const last = Notifications.useLastNotificationResponse();
  useEffect(() => {
    const noteId = noteOfResponse(last);
    if (noteId && store.getNote(noteId)) router.push(`/note/${noteId}`);
  }, [last, store]);

  return null;
}
