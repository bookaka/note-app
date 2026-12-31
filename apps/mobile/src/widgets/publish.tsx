/**
 * Publishing the to-do snapshot to the home-screen widgets (P10): written for Android into the
 * app's documents (the widget task reads it) and for iOS into the shared App Group (the WidgetKit
 * extension reads it), then each platform is asked to redraw. Everything stays on the device.
 */
import { ExtensionStorage } from "@bacons/apple-targets";
import * as FileSystem from "expo-file-system/legacy";
import { Platform } from "react-native";
import { requestWidgetUpdate } from "react-native-android-widget";
import { parseQueuedChecks, type WidgetCheck } from "../widget-actions";
import type { WidgetSnapshot } from "../widget-data";
import { QUICK_WIDGET_NAME } from "./quick-widget";
import { RING_WIDGET_NAME } from "./ring-widget";
import { ANDROID_WIDGET_NAME } from "./todo-widget";
import { draw, SNAPSHOT_FILE } from "./widget-task";

/** The App Group shared with the iOS widget (app.json ios.entitlements, targets/todos). */
export const IOS_APP_GROUP = "group.me.calmnote.app";
const IOS_KEY = "todos";
const IOS_WIDGET_KIND = "TodosWidget";
/** Where the iOS widget queues the to-dos tapped done (P12), as a JSON array. */
const IOS_CHECKS_KEY = "todoChecks";

/** The taps the iOS widget queued since the app last ran; they are removed from the queue. */
export function takeQueuedChecks(): WidgetCheck[] {
  if (Platform.OS !== "ios") return [];
  const storage = new ExtensionStorage(IOS_APP_GROUP);
  const checks = parseQueuedChecks(storage.get(IOS_CHECKS_KEY));
  if (checks.length > 0) storage.remove(IOS_CHECKS_KEY);
  return checks;
}

let last = "";
let lastQuick: string | null = null;

/** Writes the snapshot and asks the widgets to redraw (only when something shown changed). */
export async function publishSnapshot(snapshot: WidgetSnapshot): Promise<void> {
  const shown = JSON.stringify({ ...snapshot, updatedAt: 0 });
  if (shown === last) return;
  last = shown;
  const json = JSON.stringify(snapshot);
  if (Platform.OS === "android") {
    await FileSystem.writeAsStringAsync(SNAPSHOT_FILE(), json);
    for (const widgetName of [ANDROID_WIDGET_NAME, RING_WIDGET_NAME]) {
      await requestWidgetUpdate({
        widgetName,
        renderWidget: (info) => draw(widgetName, snapshot, info),
      });
    }
    // the quick-add widget shows only its label: draw it again only when that changed
    const quick = snapshot.labels.quick ?? "";
    if (quick !== lastQuick) {
      lastQuick = quick;
      await requestWidgetUpdate({
        widgetName: QUICK_WIDGET_NAME,
        renderWidget: (info) => draw(QUICK_WIDGET_NAME, snapshot, info),
      });
    }
  } else if (Platform.OS === "ios") {
    new ExtensionStorage(IOS_APP_GROUP).set(IOS_KEY, json);
    ExtensionStorage.reloadWidget(IOS_WIDGET_KIND);
  }
}
