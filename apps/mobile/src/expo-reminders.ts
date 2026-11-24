/**
 * The reminder scheduler of the app (P10): local notifications through expo-notifications. Each
 * notification carries its reminder and note ids, so the app can list its own and open the note
 * when one is tapped. The permission is asked at the first reminder only (R2).
 */
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import type { Scheduler } from "./reminders";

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

export const expoScheduler: Scheduler = {
  schedule: (o) =>
    Notifications.scheduleNotificationAsync({
      content: {
        title: o.title,
        body: o.body,
        data: { reminderId: o.reminderId, noteId: o.noteId },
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

/** The note a tapped notification is about, if any. */
export function noteOfResponse(
  r: Notifications.NotificationResponse | null | undefined,
): string | null {
  const id = r?.notification.request.content.data?.noteId;
  return typeof id === "string" ? id : null;
}
