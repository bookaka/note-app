/**
 * The Android widget task (P10, P12): Android asks for the widget's look when it is added, resized
 * or updated, and calls it when a to-do's circle is tapped. Drawing reads the snapshot the app last
 * wrote; a tap marks the item done in the store (an ordinary local edit, synced by the app), then
 * draws the widget again from a fresh snapshot. Taps on a note open it through its link.
 */
import * as FileSystem from "expo-file-system/legacy";
import { requestWidgetUpdate, type WidgetTaskHandlerProps } from "react-native-android-widget";
import { sharedStore } from "../store/open";
import { toDay } from "../tasks/dates";
import { completeTask } from "../tasks/link";
import { applyWidgetCheck } from "../widget-actions";
import { buildSnapshot, type WidgetSnapshot } from "../widget-data";
import { widgetTasks } from "../widget-tasks";
import { QuickWidget, QUICK_WIDGET_NAME } from "./quick-widget";
import { RingWidget, RING_WIDGET_NAME } from "./ring-widget";
import { ANDROID_WIDGET_NAME, TodoWidget, CHECK_ACTION, CHECK_TASK_ACTION } from "./todo-widget";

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

/**
 * The snapshot drawn again from what is in the store now. The app writes the snapshot only while it
 * runs, so a widget left alone over midnight would still show yesterday's date and tasks; Android
 * asks for an update about every half hour (app.json), and this makes that update show today. The
 * old snapshot is kept when the store cannot be read (the widget then shows what it showed).
 */
export async function rebuildSnapshot(
  snapshot: WidgetSnapshot | null,
  now = Date.now(),
): Promise<WidgetSnapshot | null> {
  if (!snapshot) return snapshot;
  try {
    const store = sharedStore();
    if (store.space !== snapshot.space) store.useSpace(snapshot.space);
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
  } catch {
    return snapshot;
  }
}

/** The widget a name stands for, drawn for the size the launcher gave it. */
function draw(
  name: string,
  snapshot: WidgetSnapshot | null,
  size: { width: number; height: number },
) {
  if (name === RING_WIDGET_NAME) return <RingWidget snapshot={snapshot} size={size} />;
  if (name === QUICK_WIDGET_NAME)
    return <QuickWidget label={snapshot?.labels.quick ?? "New task"} />;
  return <TodoWidget snapshot={snapshot} />;
}

/** After a tap, every widget of the app shows the new state, not only the one that was tapped. */
async function refreshAll(snapshot: WidgetSnapshot | null) {
  for (const widgetName of [RING_WIDGET_NAME, ANDROID_WIDGET_NAME]) {
    await requestWidgetUpdate({
      widgetName,
      renderWidget: (info) => draw(widgetName, snapshot, info),
    }).catch(() => undefined);
  }
}

export async function widgetTaskHandler(props: WidgetTaskHandlerProps): Promise<void> {
  const info = props.widgetInfo;
  switch (props.widgetAction) {
    case "WIDGET_ADDED":
    case "WIDGET_UPDATE":
      // the periodic update: draw today, not what the app last wrote
      props.renderWidget(draw(info.widgetName, await rebuildSnapshot(await readSnapshot()), info));
      break;
    case "WIDGET_RESIZED":
      props.renderWidget(draw(info.widgetName, await readSnapshot(), info));
      break;
    case "WIDGET_CLICK":
      if (props.clickAction === CHECK_ACTION) {
        const next = await check(props.clickActionData);
        props.renderWidget(draw(info.widgetName, next, info));
        await refreshAll(next);
      } else if (props.clickAction === CHECK_TASK_ACTION) {
        const next = await checkTask(props.clickActionData);
        props.renderWidget(draw(info.widgetName, next, info));
        await refreshAll(next);
      }
      break;
    default:
      break;
  }
}
