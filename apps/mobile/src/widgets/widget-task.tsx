/**
 * The Android widget task (P10, P12): Android asks for the widget's look when it is added, resized
 * or updated, and calls it when a to-do's circle is tapped. Drawing reads the snapshot the app last
 * wrote; a tap marks the item done in the store (an ordinary local edit, synced by the app), then
 * draws the widget again from a fresh snapshot. Taps on a note open it through its link.
 */
import * as FileSystem from "expo-file-system/legacy";
import {
  requestWidgetUpdate,
  type WidgetRepresentation,
  type WidgetTaskHandlerProps,
} from "react-native-android-widget";
import { sharedStore } from "../store/open";
import { toDay } from "../tasks/dates";
import { completeTask } from "../tasks/link";
import { applyWidgetCheck } from "../widget-actions";
import { buildSnapshot, type WidgetSnapshot } from "../widget-data";
import { widgetTasks } from "../widget-tasks";
import { withChecked, type WidgetTap } from "./optimistic";
import { widgetDark, widgetLight, type WidgetPalette } from "./palette";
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

async function check({
  noteId,
  key,
}: {
  noteId: string;
  key: string;
}): Promise<WidgetSnapshot | null> {
  const snapshot = await readSnapshot();
  if (!snapshot) return snapshot;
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
async function checkTask({ taskId: id }: { taskId: string }): Promise<WidgetSnapshot | null> {
  const snapshot = await readSnapshot();
  if (!snapshot) return snapshot;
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

/** The widget a name stands for, drawn for the size the launcher gave it, light and dark. */
export function draw(
  name: string,
  snapshot: WidgetSnapshot | null,
  size: { width?: number; height?: number },
): WidgetRepresentation {
  const one = (p: WidgetPalette) => {
    if (name === RING_WIDGET_NAME) return <RingWidget snapshot={snapshot} size={size} p={p} />;
    if (name === QUICK_WIDGET_NAME)
      return <QuickWidget label={snapshot?.labels.quick ?? "New task"} p={p} />;
    return <TodoWidget snapshot={snapshot} size={size} p={p} />;
  };
  return { light: one(widgetLight), dark: one(widgetDark) };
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

function tapOf(
  action: string | undefined,
  data: Record<string, unknown> | undefined,
): WidgetTap | null {
  if (action === CHECK_ACTION && typeof data?.noteId === "string" && typeof data.key === "string")
    return { noteId: data.noteId, key: data.key };
  if (action === CHECK_TASK_ACTION && typeof data?.taskId === "string")
    return { taskId: data.taskId };
  return null;
}

export async function widgetTaskHandler(props: WidgetTaskHandlerProps): Promise<void> {
  const info = props.widgetInfo;
  const name = info.widgetName;
  let shown: WidgetSnapshot | null = null;
  try {
    shown = await readSnapshot();
    switch (props.widgetAction) {
      case "WIDGET_ADDED":
      case "WIDGET_UPDATE": {
        // draw what is known at once, then today's state (the app may not have run since midnight)
        props.renderWidget(draw(name, shown, info));
        const next = await rebuildSnapshot(shown);
        if (next !== shown) props.renderWidget(draw(name, next, info));
        break;
      }
      case "WIDGET_RESIZED":
        props.renderWidget(draw(name, shown, info));
        break;
      case "WIDGET_CLICK": {
        const tap = tapOf(props.clickAction, props.clickActionData);
        if (!tap || !shown) {
          props.renderWidget(draw(name, shown, info));
          break;
        }
        // the tap shows at once; the save and the rebuild from the store follow
        props.renderWidget(draw(name, withChecked(shown, tap), info));
        let next: WidgetSnapshot | null = shown;
        try {
          next = "taskId" in tap ? await checkTask(tap) : await check(tap);
        } catch (e) {
          console.warn(`widget tap: ${e instanceof Error ? e.message : String(e)}`);
        }
        await refreshAll(next);
        break;
      }
      default:
        break;
    }
  } catch (e) {
    console.warn(`widget: ${e instanceof Error ? e.message : String(e)}`);
    // Draw again whatever happened: a widget left with an old drawing can keep ignoring taps.
    if (props.widgetAction !== "WIDGET_DELETED") props.renderWidget(draw(name, shown, info));
  }
}
