/**
 * The Android widget task (P10, P12): Android asks for the widget's look when it is added, resized
 * or updated, and calls it when a to-do's circle is tapped. Drawing reads the snapshot the app last
 * wrote; a tap marks the item done in the store (an ordinary local edit, synced by the app), then
 * draws the widget again from a fresh snapshot. Taps on a note open it through its link.
 */
import * as FileSystem from "expo-file-system/legacy";
import type { WidgetTaskHandlerProps } from "react-native-android-widget";
import { sharedStore } from "../store/open";
import { toDay } from "../tasks/dates";
import { completeTask } from "../tasks/link";
import { applyWidgetCheck } from "../widget-actions";
import { buildSnapshot, type WidgetSnapshot } from "../widget-data";
import { widgetTasks } from "../widget-tasks";
import { QuickWidget, QUICK_WIDGET_NAME } from "./quick-widget";
import { RingWidget, RING_WIDGET_NAME } from "./ring-widget";
import { TodoWidget, CHECK_ACTION, CHECK_TASK_ACTION } from "./todo-widget";

export const SNAPSHOT_FILE = () => `${FileSystem.documentDirectory ?? ""}widget-todos.json`;

export async function readSnapshot(): Promise<WidgetSnapshot | null> {
  try {
    const raw = await FileSystem.readAsStringAsync(SNAPSHOT_FILE());
    const parsed = JSON.parse(raw) as WidgetSnapshot;
    return parsed.version === 2 ? parsed : null;
  } catch {
    return null; // not written yet
  }
}

async function check(data: Record<string, unknown> | undefined): Promise<WidgetSnapshot | null> {
  const snapshot = await readSnapshot();
  const noteId = data?.noteId;
  const key = data?.key;
  if (!snapshot || typeof noteId !== "string" || typeof key !== "string") return snapshot;
  const store = sharedStore();
  // Without the app running the store starts in the guest space: use the snapshot's.
  if (store.space !== snapshot.space) store.useSpace(snapshot.space);
  if (!applyWidgetCheck(store, { noteId, key })) return snapshot;
  const next = buildSnapshot(
    store.widgetNotes(),
    (id) => store.loadBody(id),
    Date.now(),
    snapshot.labels,
    snapshot.space,
    widgetTasks(store, Date.now(), snapshot.labels.lang ?? "en"),
  );
  await FileSystem.writeAsStringAsync(SNAPSHOT_FILE(), JSON.stringify(next));
  return next;
}

/** A tap on the circle of a task of today: tick it (and its checklist item), then redraw. */
async function checkTask(
  data: Record<string, unknown> | undefined,
): Promise<WidgetSnapshot | null> {
  const snapshot = await readSnapshot();
  const id = data?.taskId;
  if (!snapshot || typeof id !== "string") return snapshot;
  const store = sharedStore();
  if (store.space !== snapshot.space) store.useSpace(snapshot.space);
  const task = store.getTask(id);
  if (!task) return snapshot;
  const now = Date.now();
  completeTask(store, task, true, toDay(new Date(now)));
  const next = buildSnapshot(
    store.widgetNotes(),
    (noteId) => store.loadBody(noteId),
    now,
    snapshot.labels,
    snapshot.space,
    widgetTasks(store, now, snapshot.labels.lang ?? "en"),
  );
  await FileSystem.writeAsStringAsync(SNAPSHOT_FILE(), JSON.stringify(next));
  return next;
}

export async function widgetTaskHandler(props: WidgetTaskHandlerProps): Promise<void> {
  switch (props.widgetAction) {
    case "WIDGET_ADDED":
    case "WIDGET_UPDATE":
    case "WIDGET_RESIZED": {
      const snapshot = await readSnapshot();
      const name = props.widgetInfo.widgetName;
      props.renderWidget(
        name === RING_WIDGET_NAME ? (
          <RingWidget snapshot={snapshot} />
        ) : name === QUICK_WIDGET_NAME ? (
          <QuickWidget label={snapshot?.labels.quick ?? "New task"} />
        ) : (
          <TodoWidget snapshot={snapshot} />
        ),
      );
      break;
    }
    case "WIDGET_CLICK":
      if (props.clickAction === CHECK_ACTION) {
        props.renderWidget(<TodoWidget snapshot={await check(props.clickActionData)} />);
      } else if (props.clickAction === CHECK_TASK_ACTION) {
        props.renderWidget(<TodoWidget snapshot={await checkTask(props.clickActionData)} />);
      }
      break;
    default:
      break;
  }
}
