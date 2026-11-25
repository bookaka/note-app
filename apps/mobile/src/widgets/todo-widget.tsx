/**
 * The Android home-screen widget (P10): open to-dos of the pinned (or recent) notes, drawn by
 * react-native-android-widget from the snapshot the app writes. A tap on a note opens it in the app.
 */
import { FlexWidget, TextWidget } from "react-native-android-widget";
import type { WidgetSnapshot } from "../widget-data";

export const ANDROID_WIDGET_NAME = "Todos";
/** The click action of a to-do's circle: mark it done (P12). */
export const CHECK_ACTION = "CHECK";
/** The click action of a task's circle: mark the task done (P14). */
export const CHECK_TASK_ACTION = "CHECK_TASK";

const noteUri = (id: string) => `notespike://note/${id}`;

export function TodoWidget({ snapshot }: { snapshot: WidgetSnapshot | null }) {
  const notes = snapshot?.notes ?? [];
  const tasks = snapshot?.tasks ?? [];
  const labels = snapshot?.labels ?? {
    title: "To-do",
    empty: "Nothing to do",
    more: "{count} more",
  };
  return (
    <FlexWidget
      style={{
        height: "match_parent",
        width: "match_parent",
        backgroundColor: "#ffffff",
        borderRadius: 16,
        padding: 12,
        flexDirection: "column",
      }}
      clickAction="OPEN_APP"
    >
      <TextWidget
        text={labels.title}
        style={{ fontSize: 15, fontWeight: "700", color: "#1f2937" }}
      />
      {notes.length === 0 && tasks.length === 0 && (
        <TextWidget text={labels.empty} style={{ fontSize: 13, color: "#6b7280", marginTop: 6 }} />
      )}
      {tasks.map((task) => (
        <FlexWidget
          key={task.id}
          style={{
            flexDirection: "row",
            alignItems: "center",
            marginTop: 6,
            width: "match_parent",
          }}
        >
          <TextWidget
            text="○"
            style={{ fontSize: 18, color: "#4a55b8", paddingRight: 8 }}
            clickAction={CHECK_TASK_ACTION}
            clickActionData={{ taskId: task.id }}
          />
          <FlexWidget
            style={{ flexDirection: "column", flex: 1 }}
            clickAction="OPEN_URI"
            clickActionData={{ uri: `notespike://task/${task.id}` }}
          >
            <TextWidget text={task.title} maxLines={1} style={{ fontSize: 14, color: "#111827" }} />
            {task.time !== "" && (
              <TextWidget
                text={task.time}
                maxLines={1}
                style={{ fontSize: 12, color: task.late ? "#d8574a" : "#4a55b8" }}
              />
            )}
          </FlexWidget>
        </FlexWidget>
      ))}
      {(snapshot?.tasksOpen ?? 0) > tasks.length && (
        <TextWidget
          text={labels.more.replace("{count}", String((snapshot?.tasksOpen ?? 0) - tasks.length))}
          style={{ fontSize: 12, color: "#6b7280", marginTop: 2 }}
        />
      )}
      {notes.map((n) => (
        <FlexWidget
          key={n.id}
          style={{ flexDirection: "column", marginTop: 8, width: "match_parent" }}
          clickAction="OPEN_URI"
          clickActionData={{ uri: noteUri(n.id) }}
        >
          <TextWidget
            text={n.title || "…"}
            maxLines={1}
            style={{ fontSize: 13, fontWeight: "600", color: "#3b6cff" }}
          />
          {n.open.map((item) => (
            <FlexWidget
              key={`${n.id}-${item.key}`}
              style={{
                flexDirection: "row",
                alignItems: "center",
                marginTop: 2,
                width: "match_parent",
              }}
            >
              <TextWidget
                text="○"
                style={{ fontSize: 16, color: "#3b6cff", paddingRight: 8 }}
                clickAction={CHECK_ACTION}
                clickActionData={{ noteId: n.id, key: item.key }}
              />
              <TextWidget
                text={item.text}
                maxLines={1}
                style={{ fontSize: 13, color: "#111827" }}
              />
            </FlexWidget>
          ))}
          {n.openCount > n.open.length && (
            <TextWidget
              text={labels.more.replace("{count}", String(n.openCount - n.open.length))}
              style={{ fontSize: 12, color: "#6b7280", marginTop: 2 }}
            />
          )}
        </FlexWidget>
      ))}
    </FlexWidget>
  );
}
