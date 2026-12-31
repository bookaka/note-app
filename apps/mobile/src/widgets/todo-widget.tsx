/**
 * The Android home-screen widget (P10): today's tasks, then the open to-dos of the pinned (or
 * recent) notes, drawn by react-native-android-widget from the snapshot the app writes. A tap on a
 * circle marks the item done; a tap on a note or a task opens it in the app. Only as many rows as
 * fit in the widget's height are drawn, with "N more" for the rest.
 */
import { FlexWidget, TextWidget } from "react-native-android-widget";
import type { WidgetSnapshot } from "../widget-data";
import { widgetLight, type WidgetPalette } from "./palette";
import { AddButton, Card, CheckCircle } from "./parts";

export const ANDROID_WIDGET_NAME = "Todos";
/** The click action of a to-do's circle: mark it done (P12). */
export const CHECK_ACTION = "CHECK";
/** The click action of a task's circle: mark the task done (P14). */
export const CHECK_TASK_ACTION = "CHECK_TASK";

const noteUri = (id: string) => `calmnote://note/${id}`;

/** Heights (dp) used to decide how many rows fit. */
const HEAD = 46;
const ROW = 40;
const NOTE_TITLE = 26;
const MORE = 20;

type Row =
  | { kind: "task"; id: string; title: string; time: string; late: boolean }
  | { kind: "note"; id: string; title: string }
  | { kind: "item"; noteId: string; key: string; text: string }
  | { kind: "more"; id: string; count: number };

/** The rows that fit in `height` dp (all of them when the height is unknown). */
export function todoRows(snapshot: WidgetSnapshot | null, height?: number): Row[] {
  const tasks = snapshot?.tasks ?? [];
  const notes = snapshot?.notes ?? [];
  let room = height === undefined ? Infinity : height - 28 - HEAD;
  const out: Row[] = [];
  const take = (r: Row, h: number) => {
    if (room < h) return false;
    room -= h;
    out.push(r);
    return true;
  };
  const tasksOpen = snapshot?.tasksOpen ?? tasks.length;
  let shownTasks = 0;
  for (const t of tasks) {
    // keep room for the "more" line when something is left out
    if (room < ROW + (tasks.length - shownTasks > 1 ? MORE : 0) && height !== undefined) break;
    take({ kind: "task", ...t }, ROW);
    shownTasks++;
  }
  if (tasksOpen > shownTasks)
    take({ kind: "more", id: "tasks", count: tasksOpen - shownTasks }, MORE);
  for (const n of notes) {
    if (!take({ kind: "note", id: n.id, title: n.title }, NOTE_TITLE)) break;
    let shown = 0;
    for (const item of n.open) {
      if (height !== undefined && room < ROW + MORE) break;
      take({ kind: "item", noteId: n.id, key: item.key, text: item.text }, ROW);
      shown++;
    }
    if (n.openCount > shown && !take({ kind: "more", id: n.id, count: n.openCount - shown }, MORE))
      break;
  }
  return out;
}

function TaskLine({
  p,
  title,
  sub,
  late,
}: {
  p: WidgetPalette;
  title: string;
  sub?: string;
  late?: boolean;
}) {
  return (
    <FlexWidget style={{ flexDirection: "column", flex: 1, paddingRight: 6 }}>
      <TextWidget
        text={title}
        maxLines={1}
        truncate="END"
        style={{ fontSize: 14, color: p.text }}
      />
      {sub !== undefined && sub !== "" && (
        <TextWidget
          text={sub}
          maxLines={1}
          style={{ fontSize: 12, color: late ? p.danger : p.violet }}
        />
      )}
    </FlexWidget>
  );
}

export function TodoWidget({
  snapshot,
  size,
  p = widgetLight,
}: {
  snapshot: WidgetSnapshot | null;
  size?: { width?: number; height?: number };
  p?: WidgetPalette;
}) {
  const labels = snapshot?.labels ?? {
    title: "To-do",
    empty: "Nothing to do",
    more: "{count} more",
  };
  const rows = todoRows(snapshot, size?.height);
  const nothing = (snapshot?.tasks ?? []).length === 0 && (snapshot?.notes ?? []).length === 0;
  return (
    <Card p={p}>
      <FlexWidget
        style={{
          flexDirection: "row",
          alignItems: "center",
          width: "match_parent",
          marginBottom: 6,
        }}
      >
        <FlexWidget style={{ flex: 1 }}>
          <TextWidget
            text={labels.title}
            maxLines={1}
            style={{ fontSize: 16, fontWeight: "700", color: p.text }}
          />
        </FlexWidget>
        <AddButton p={p} />
      </FlexWidget>
      {nothing && (
        <TextWidget text={labels.empty} style={{ fontSize: 14, color: p.muted, marginTop: 4 }} />
      )}
      {rows.map((r) => {
        if (r.kind === "task")
          return (
            <FlexWidget
              key={`t-${r.id}`}
              style={{
                flexDirection: "row",
                alignItems: "center",
                width: "match_parent",
                height: ROW - 4,
                marginTop: 4,
                borderRadius: 14,
                backgroundColor: r.late ? p.rowLate : p.row,
              }}
            >
              <CheckCircle
                color={r.late ? p.danger : p.pink}
                clickAction={CHECK_TASK_ACTION}
                clickActionData={{ taskId: r.id }}
              />
              <FlexWidget
                style={{ flex: 1, height: "match_parent", justifyContent: "center" }}
                clickAction="OPEN_URI"
                clickActionData={{ uri: `calmnote://task/${r.id}` }}
              >
                <TaskLine p={p} title={r.title} sub={r.time} late={r.late} />
              </FlexWidget>
            </FlexWidget>
          );
        if (r.kind === "note")
          return (
            <FlexWidget
              key={`n-${r.id}`}
              style={{ width: "match_parent", height: NOTE_TITLE, justifyContent: "flex-end" }}
              clickAction="OPEN_URI"
              clickActionData={{ uri: noteUri(r.id) }}
            >
              <TextWidget
                text={r.title || "…"}
                maxLines={1}
                truncate="END"
                style={{ fontSize: 12, fontWeight: "700", color: p.violet }}
              />
            </FlexWidget>
          );
        if (r.kind === "item")
          return (
            <FlexWidget
              key={`i-${r.noteId}-${r.key}`}
              style={{
                flexDirection: "row",
                alignItems: "center",
                width: "match_parent",
                height: ROW,
              }}
            >
              <CheckCircle
                color={p.violet}
                clickAction={CHECK_ACTION}
                clickActionData={{ noteId: r.noteId, key: r.key }}
              />
              <FlexWidget
                style={{ flex: 1, height: "match_parent", justifyContent: "center" }}
                clickAction="OPEN_URI"
                clickActionData={{ uri: noteUri(r.noteId) }}
              >
                <TaskLine p={p} title={r.text} />
              </FlexWidget>
            </FlexWidget>
          );
        return (
          <TextWidget
            key={`m-${r.id}`}
            text={labels.more.replace("{count}", String(r.count))}
            style={{ fontSize: 12, color: p.muted, marginTop: 4, paddingLeft: 8 }}
          />
        );
      })}
    </Card>
  );
}
