/**
 * Asking for location the way Google Play requires for "all the time": only when the person is
 * setting up a reminder by place (never at start), after the app's own dialog says what the
 * location is for, including when the app is closed. On Android 11 and later the "all the time"
 * choice is made in the phone's Settings, which the second request opens.
 */
import { Alert } from "react-native";
import type { MessageKey } from "../i18n";
import { requestLocationAccess, type LocationAccess } from "./geofence";

type T = (key: MessageKey, params?: Record<string, string | number>) => string;

const disclose = (t: T) =>
  new Promise<boolean>((resolve) =>
    Alert.alert(
      t("locationDisclosureTitle"),
      t("locationDisclosureBody"),
      [
        { text: t("locationNotNow"), style: "cancel", onPress: () => resolve(false) },
        { text: t("locationContinue"), onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );

/**
 * Makes sure reminders by place can work: explains, asks, and tells the person what is missing.
 * Returns the access given (denied when the person said "not now").
 */
export async function ensureLocationForReminders(t: T): Promise<LocationAccess> {
  if (!(await disclose(t))) return "denied";
  let access: LocationAccess;
  try {
    access = await requestLocationAccess();
  } catch {
    access = "denied";
  }
  if (access === "denied") Alert.alert(t("locationDenied"));
  else if (access === "only-while-open") Alert.alert(t("locationOnlyWhileOpen"));
  return access;
}
