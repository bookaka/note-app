/**
 * The reminder scheduler of the app (P10): local notifications through expo-notifications. Each
 * notification carries its reminder and note ids, so the app can list its own and open the note
 * when one is tapped. The permission is asked at the first reminder only (R2).
 */
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import type { ReminderEntry, Scheduler } from "./reminders";
import { FOCUS_ID } from "./tasks/focus-timer";

const CHANNEL = "reminders";

Notifications.setNotificationHandler({
  handleNotification: () =>
    Promise.resolve({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
});

/** Asks for the permission when needed; true when reminders can be shown. */
export async function ensureNotificationPermission(channelName: string): Promise<boolean> {
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync(CHANNEL, {
      name: channelName,
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) return false;
  return (await Notifications.requestPermissionsAsync()).granted;
}

function trigger(
  at: number,
  repeat: "none" | "daily" | "weekly",
): Notifications.NotificationTriggerInput {
  const d = new Date(at);
  const channelId = Platform.OS === "android" ? CHANNEL : undefined;
  if (repeat === "daily") {
    return {
      type: Notifications.SchedulableTriggerInputTypes.DAILY,
      hour: d.getHours(),
      minute: d.getMinutes(),
      channelId,
    };
  }
  if (repeat === "weekly") {
    return {
      type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
      weekday: d.getDay() + 1, // 1 = Sunday
      hour: d.getHours(),
      minute: d.getMinutes(),
      channelId,
    };
  }
  return { type: Notifications.SchedulableTriggerInputTypes.DATE, date: d, channelId };
}

const TASK_CATEGORY = "task";
export const ACTION_DONE = "done";
export const ACTION_SNOOZE = "snooze";
export const SNOOZE_MINUTES = 10;

/** The buttons of a task's reminder: Done, and Snooze for ten minutes (P14). */
export async function registerTaskActions(labels: { done: string; snooze: string }): Promise<void> {
  await Notifications.setNotificationCategoryAsync(TASK_CATEGORY, [
    { identifier: ACTION_DONE, buttonTitle: labels.done, options: { opensAppToForeground: false } },
    {
      identifier: ACTION_SNOOZE,
      buttonTitle: labels.snooze,
      options: { opensAppToForeground: false },
    },
  ]);
}

/** Snoozes a task: the same notification again in a few minutes (not tied to a reminder row). */
export async function snoozeTask(o: {
  taskId: string;
  title: string;
  body: string;
  minutes: number;
}): Promise<void> {
  await Notifications.scheduleNotificationAsync({
    content: {
      title: o.title,
      body: o.body,
      data: { taskId: o.taskId, noteId: "" },
      categoryIdentifier: TASK_CATEGORY,
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
      seconds: o.minutes * 60,
      channelId: Platform.OS === "android" ? CHANNEL : undefined,
    },
  });
}

/** A task's notification now (a place was reached or left): with the Done and Snooze buttons. */
export async function notifyNow(o: { taskId: string; title: string; body: string }): Promise<void> {
  await Notifications.scheduleNotificationAsync({
    content: {
      title: o.title,
      body: o.body,
      data: { taskId: o.taskId, noteId: "" },
      categoryIdentifier: TASK_CATEGORY,
    },
    trigger: Platform.OS === "android" ? { channelId: CHANNEL } : null,
  });
}

/** Takes a notification off the shade (a button of it was used). */
export async function dismissNotification(identifier: string): Promise<void> {
  await Notifications.dismissNotificationAsync(identifier).catch(() => undefined);
}

/** What a tapped notification is for: a task (and the button used, if any). */
export function taskOfResponse(
  r: Notifications.NotificationResponse | null | undefined,
): { taskId: string; action: string; key: string } | null {
  const data = r?.notification.request.content.data;
  if (!r || !data) return null;
  const reminderId = data.reminderId;
  const fromReminder =
    typeof reminderId === "string" && reminderId.startsWith("task:")
      ? reminderId.split(":")[1]
      : null;
  const taskId = typeof data.taskId === "string" ? data.taskId : fromReminder;
  if (!taskId) return null;
  return {
    taskId,
    action: r.actionIdentifier,
    key: `${r.notification.request.identifier}:${r.actionIdentifier}`,
  };
}

export const expoScheduler: Scheduler = {
  schedule: (o) =>
    Notifications.scheduleNotificationAsync({
      content: {
        title: o.title,
        body: o.body,
        data: { reminderId: o.reminderId, noteId: o.noteId },
        categoryIdentifier: o.reminderId.startsWith("task:") ? TASK_CATEGORY : undefined,
      },
      trigger: trigger(o.at, o.repeat),
    }),
  cancel: (id) => Notifications.cancelScheduledNotificationAsync(id),
  list: async () =>
    (await Notifications.getAllScheduledNotificationsAsync()).flatMap((n) => {
      const reminderId = n.content.data?.reminderId;
      return typeof reminderId === "string" ? [{ notificationId: n.identifier, reminderId }] : [];
    }),
};

/**
 * Sets the notification of the focus session now (or takes it off, with null). The pass over all
 * reminders does the same a moment later; this one is for a phone put away right after Start.
 */
export async function setFocusAlarm(entry: ReminderEntry | null): Promise<void> {
  for (const s of await expoScheduler.list())
    if (s.reminderId.startsWith(FOCUS_ID)) await expoScheduler.cancel(s.notificationId);
  if (entry)
    await expoScheduler.schedule({
      reminderId: entry.id,
      noteId: "",
      title: entry.title,
      body: entry.body ?? "",
      at: entry.at,
      repeat: "none",
    });
}

/** The reminder id a tapped notification carries, if any. */
export function reminderOfResponse(
  r: Notifications.NotificationResponse | null | undefined,
): string | null {
  const id = r?.notification.request.content.data?.reminderId;
  return typeof id === "string" ? id : null;
}

/** The note a tapped notification is about, if any. */
export function noteOfResponse(
  r: Notifications.NotificationResponse | null | undefined,
): string | null {
  const id = r?.notification.request.content.data?.noteId;
  return typeof id === "string" ? id : null;
}
