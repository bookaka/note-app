/**
 * Push notifications of the phone app, through Expo's push service. Two kinds arrive:
 * - "sync" is silent: a task or a reminder changed on another device. The app wakes, syncs and sets this
 *   phone's own reminders again, so a time changed on the web rings at the right moment here.
 * - "notice" is shown by the system: someone mentioned you, and the like, without any text of a note.
 *
 * It needs an Expo project (`extra.eas.projectId` in app.json, see docs/runbook.md). In a build without
 * one, or on a server that has it off, nothing here does anything.
 */
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { getLocales } from "expo-localization";
import { useEffect } from "react";
import { Platform } from "react-native";
import { refreshDevice } from "./device-refresh";
import { type Language, resolveLanguage } from "./i18n";
import type { LocalStore } from "./store";
import { sharedStore } from "./store/open";
import { useStoreQuery, useT } from "./store/provider";
import type { ApiClient } from "./sync/api";
import { syncOnce } from "./sync/one-pass";
import { pushKind } from "./push-kind";
import { syncWithoutApp, useSession } from "./sync/provider";

const PUSH_TASK = "calmnote-push";

function projectId(): string | null {
  const extra = (Constants.expoConfig?.extra ?? {}) as { eas?: { projectId?: string } };
  return extra.eas?.projectId ?? null;
}

/** Whether this build can get push notifications at all (it has an Expo project). */
export const phonePushAvailable = (): boolean => projectId() !== null;

const isOn = (store: LocalStore) => store.getSetting("phonePush") !== "off";

/** This phone's push address, or null (no Play services, offline, no permission on an iPhone). */
async function pushToken(): Promise<string | null> {
  const project = projectId();
  if (!project) return null;
  try {
    return (await Notifications.getExpoPushTokenAsync({ projectId: project })).data;
  } catch {
    return null;
  }
}

/** Tells the server this phone's address. A server without phone push answers 404: nothing to do. */
async function register(api: ApiClient, language: Language): Promise<void> {
  const token = await pushToken();
  if (!token) return;
  await api
    .request("PUT", "/v1/push/phone", { body: { token, platform: Platform.OS, language } })
    .catch(() => undefined);
}

/** Turned off in Settings: the server forgets the phone (signing out does that by itself). */
export async function unregisterPhone(api: ApiClient): Promise<void> {
  const token = await pushToken();
  if (!token) return;
  await api.request("POST", "/v1/push/phone/remove", { body: { token } }).catch(() => undefined);
}

/** Registers this phone at every start while signed in, and again when its address changes. */
export function usePhonePush(): void {
  const { api, state } = useSession();
  const { lang } = useT();
  const on = useStoreQuery(isOn);
  const active = phonePushAvailable() && on && state === "signed_in";
  useEffect(() => {
    if (!active) return;
    void register(api, lang);
    const sub = Notifications.addPushTokenListener(() => void register(api, lang));
    return () => sub.remove();
  }, [active, api, lang]);
}

/** Whether a tapped notification is one the server sent about a notice. */
export function isNoticePush(r: Notifications.NotificationResponse): boolean {
  return pushKind(r.notification.request.content.data) === "notice";
}

async function onPush(store: LocalStore): Promise<void> {
  await syncOnce(() => syncWithoutApp(store));
  const lang = resolveLanguage(
    store.getSetting("language"),
    getLocales().map((l) => l.languageTag),
  );
  await refreshDevice(store, lang);
}

// Defined when this file is loaded at the app's start (index.js), also when the system starts the app
// only to deliver a push.
TaskManager.defineTask<Notifications.NotificationTaskPayload>(PUSH_TASK, async ({ data }) => {
  if (!data || "actionIdentifier" in data || pushKind(data.data) !== "sync") {
    return Notifications.BackgroundNotificationTaskResult.NoData;
  }
  try {
    await onPush(sharedStore());
    return Notifications.BackgroundNotificationTaskResult.NewData;
  } catch (e) {
    console.warn(`push: ${e instanceof Error ? e.name : ""}`);
    return Notifications.BackgroundNotificationTaskResult.Failed;
  }
});
if (phonePushAvailable()) {
  void Notifications.registerTaskAsync(PUSH_TASK).catch(() => undefined);
}
