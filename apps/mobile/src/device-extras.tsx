/**
 * Device-side extras that follow the local store (P10): reminders are reconciled with the phone's
 * scheduled notifications, and the home-screen widgets get a fresh to-do snapshot. Both run shortly
 * after the store changes (a sync pass, an edit, a sign-out) and at start. A tapped reminder opens
 * its note.
 */
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import {
  ACTION_DONE,
  ACTION_SNOOZE,
  expoScheduler,
  noteOfResponse,
  dismissNotification,
  registerTaskActions,
  SNOOZE_MINUTES,
  snoozeTask,
  taskOfResponse,
} from "./expo-reminders";
import { record } from "./diagnostics";
import { NetworkError, SessionEndedError, UpgradeRequiredError } from "./sync/api";
import { systemRecognizer } from "./expo-ocr";
import { runOcr } from "./ocr";
import { syncGeofences } from "./places/geofence";
import { reconcileReminders } from "./reminders";
import { rangeLabel, toDay } from "./tasks/dates";
import { completeTask, effectiveTasks } from "./tasks/link";
import { morningSummaries, eveningReviews, taskReminders } from "./tasks/reminders";
import { useStore, useT } from "./store/provider";
import { buildSnapshot } from "./widget-data";
import { widgetTasks } from "./widget-tasks";
import { applyWidgetCheck } from "./widget-actions";
import { publishSnapshot, takeQueuedChecks } from "./widgets/publish";

const DEBOUNCE_MS = 1500;

export function DeviceExtras() {
  const store = useStore();
  const { t, lang } = useT();

  // Errors nobody caught are written to the on-device crash log before the app goes on (or stops).
  useEffect(() => {
    type Handler = (error: unknown, fatal?: boolean) => void;
    const utils = (
      globalThis as {
        ErrorUtils?: { getGlobalHandler(): Handler; setGlobalHandler(h: Handler): void };
      }
    ).ErrorUtils;
    if (!utils) return;
    const previous = utils.getGlobalHandler();
    utils.setGlobalHandler((error, fatal) => {
      record(store, "error", error);
      previous(error, fatal);
    });
    return () => utils.setGlobalHandler(previous);
  }, [store]);

  // A promise that fails with nobody listening is an error too. In development React Native's own
  // tracker shows these in the red box, so this one is for the release build only.
  useEffect(() => {
    if (__DEV__) return;
    const hermes = (
      globalThis as {
        HermesInternal?: {
          enablePromiseRejectionTracker?: (o: {
            allRejections: boolean;
            onUnhandled: (id: number, error: unknown) => void;
            onHandled: (id: number) => void;
          }) => void;
        };
      }
    ).HermesInternal;
    hermes?.enablePromiseRejectionTracker?.({
      allRejections: true,
      onUnhandled: (_id, error) => {
        // being offline, a sign-in that ended or an old app are states, not crashes
        if (
          error instanceof NetworkError ||
          error instanceof SessionEndedError ||
          error instanceof UpgradeRequiredError
        )
          return;
        record(store, "error", error);
      },
      onHandled: () => undefined,
    });
  }, [store]);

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
            ...(store.getSetting("morningSummary") === "off"
              ? []
              : morningSummaries(tasks, now, (n) => t("summaryTitle", { n }))),
            ...(store.getSetting("reviewReminder") === "off"
              ? []
              : eveningReviews(tasks, now, {
                  title: t("reviewNudgeTitle"),
                  body: t("reviewNudgeBody"),
                })),
          ],
          expoScheduler,
          { untitled: t("untitled"), body: t("reminderBody") },
        ).catch((e: unknown) => console.warn(`reminders: ${e instanceof Error ? e.name : ""}`));
        // Reminders by place: the phone watches the places of tasks that are not done.
        await syncGeofences(store, {
          arrive: t("placeArrived", { place: "{place}" }),
          leave: t("placeLeft", { place: "{place}" }),
        });
        const snapshot = buildSnapshot(
          store.widgetNotes(),
          (id) => store.loadBody(id),
          Date.now(),
          {
            title: t("widgetTitle"),
            empty: t("widgetEmpty"),
            quick: t("quickAddTitle"),
            more: t("widgetMore"),
            today: t("widgetToday"),
            left: t("widgetLeft"),
            allDone: t("widgetAllDone"),
            tasksToday: t("widgetTasksToday"),
            calm: t("widgetCalm"),
            none: t("widgetNone"),
            add: t("widgetAdd"),
            lang,
          },
          store.space,
          widgetTasks(store, Date.now(), lang),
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
  const handled = useRef<typeof last>(null);
  useEffect(() => {
    const noteId = noteOfResponse(last);
    const task = taskOfResponse(last);
    const key = task?.key ?? null;
    if (last && handled.current === last) return; // language changes re-run this; a tap runs once
    handled.current = last ?? null;
    // A notification button runs once: the last response stays around until the next one.
    if (task && key !== store.getSetting("lastNotifAction")) {
      const found = store.getTask(task.taskId);
      if (task.action === ACTION_DONE || task.action === ACTION_SNOOZE) {
        store.setSetting("lastNotifAction", key ?? "");
        if (last) void dismissNotification(last.notification.request.identifier);
        if (found && task.action === ACTION_DONE) {
          completeTask(store, found, true, toDay(new Date()));
        } else if (found) {
          void snoozeTask({
            taskId: found.id,
            title: found.title,
            body: t("taskStartsAt", { time: rangeLabel(found, lang) }),
            minutes: SNOOZE_MINUTES,
          });
        }
        return;
      }
      // A plain tap: open the note, or else the task itself.
      store.setSetting("lastNotifAction", key ?? "");
      if (found && !noteId) {
        router.push(`/task/${found.id}`);
        return;
      }
    }
    if (noteId && store.getNote(noteId)) router.push(`/note/${noteId}`);
  }, [last, store, t, lang]);

  useEffect(() => {
    void registerTaskActions({ done: t("actionDone"), snooze: t("actionSnooze") });
  }, [t]);

  return null;
}
