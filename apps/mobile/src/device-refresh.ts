/**
 * Brings what lives outside the app's screens in line with the store: the scheduled reminder
 * notifications, the watched places and the home-screen widgets. The open app runs it after every
 * change (device-extras.tsx); a push that wakes the app runs it after syncing (phone-push.ts).
 */
import { expoScheduler } from "./expo-reminders";
import { type Language, translate, type MessageKey } from "./i18n";
import { syncGeofences } from "./places/geofence";
import { reconcileReminders } from "./reminders";
import type { LocalStore } from "./store";
import { isDoneOn, toDay } from "./tasks/dates";
import { effectiveTasks } from "./tasks/link";
import { focusReminder, readSession } from "./tasks/focus-timer";
import { morningSummaries, eveningReviews, reviewTime, taskReminders } from "./tasks/reminders";
import { buildSnapshot } from "./widget-data";
import { widgetTasks } from "./widget-tasks";
import { applyWidgetCheck } from "./widget-actions";
import { publishSnapshot, takeQueuedChecks } from "./widgets/publish";

export async function refreshDevice(store: LocalStore, lang: Language): Promise<void> {
  const t = (key: MessageKey, params?: Record<string, string | number>) =>
    translate(lang, key, params);
  // P12: to-dos checked on the iOS widget while the app was not running.
  for (const c of takeQueuedChecks()) applyWidgetCheck(store, c);
  // Note reminders (P10) and the reminders of tasks (P14), in one pass.
  const now = Date.now();
  const tasks = effectiveTasks(store, store.listTasks(), toDay(new Date(now)));
  // The end of a focus session, unless its task was finished or deleted meanwhile.
  const kept = readSession(store.getSetting("focusSession"), now);
  const focusTask = kept && tasks.find((x) => x.id === kept.taskId);
  const focus = focusTask && !isDoneOn(focusTask, toDay(new Date(now))) ? kept : null;
  await reconcileReminders(
    [
      ...store.activeReminders(),
      ...taskReminders(tasks, now, lang, (time) => t("taskStartsAt", { time })),
      ...(store.getSetting("morningSummary") === "off"
        ? []
        : morningSummaries(tasks, now, (n) => t("summaryTitle", { n }))),
      ...(store.getSetting("reviewReminder") === "off"
        ? []
        : eveningReviews(
            tasks,
            now,
            {
              title: t("reviewNudgeTitle"),
              body: t("reviewNudgeBody"),
              weekTitle: t("reviewWeekNudgeTitle"),
              weekBody: t("reviewWeekNudgeBody"),
            },
            reviewTime(store.getSetting("reviewAt")),
          )),
      ...focusReminder(focus, t("focusFinished"), focusTask?.title ?? "", now),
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
}
