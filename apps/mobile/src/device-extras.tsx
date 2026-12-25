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
  noteOfResponse,
  dismissNotification,
  registerTaskActions,
  reminderOfResponse,
  SNOOZE_MINUTES,
  snoozeTask,
  taskOfResponse,
} from "./expo-reminders";
import { refreshDevice } from "./device-refresh";
import { record } from "./diagnostics";
import { NetworkError, SessionEndedError, UpgradeRequiredError } from "./sync/api";
import { isNoticePush, usePhonePush } from "./phone-push";
import { systemRecognizer } from "./expo-ocr";
import { runOcr } from "./ocr";
import { rangeLabel, toDay } from "./tasks/dates";
import { focusTaskOf } from "./tasks/focus-timer";
import { completeTask } from "./tasks/link";
import { useStore, useT } from "./store/provider";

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
        await refreshDevice(store, lang);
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
  }, [store, lang]);

  usePhonePush();

  // A tapped reminder opens its note (also when the tap started the app).
  const last = Notifications.useLastNotificationResponse();
  const handled = useRef<typeof last>(null);
  useEffect(() => {
    const noteId = noteOfResponse(last);
    const task = taskOfResponse(last);
    const key = task?.key ?? null;
    if (last && handled.current === last) return; // language changes re-run this; a tap runs once
    handled.current = last ?? null;
    if (last && isNoticePush(last)) {
      const seen = `push:${last.notification.request.identifier}`;
      if (store.getSetting("lastNotifAction") !== seen) {
        store.setSetting("lastNotifAction", seen);
        router.push("/notices");
      }
      return;
    }
    // The end of a focus session, or the evening review: a tap opens that screen (once).
    const reminder = reminderOfResponse(last);
    const focused = focusTaskOf(reminder);
    if (reminder && (focused || reminder.startsWith("review:"))) {
      if (store.getSetting("lastNotifAction") === reminder) return;
      store.setSetting("lastNotifAction", reminder);
      if (!focused) router.navigate("/review");
      else if (store.getTask(focused))
        router.navigate({ pathname: "/focus", params: { id: focused } });
      return;
    }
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
