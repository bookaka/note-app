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

const noteUri = (id: string) => `calmnote://note/${id}`;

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
        borderRadius: 20,
        borderWidth: 2,
        borderColor: "#121016",
        padding: 12,
        flexDirection: "column",
      }}
      clickAction="OPEN_APP"
    >
      <FlexWidget style={{ flexDirection: "row", alignItems: "center", width: "match_parent" }}>
        <FlexWidget style={{ flex: 1 }}>
          <TextWidget
            text={labels.title}
            style={{ fontSize: 15, fontWeight: "700", color: "#121016" }}
          />
        </FlexWidget>
        {/* + opens the quick add of the app */}
        <FlexWidget
          style={{
            width: 32,
            height: 32,
            borderRadius: 16,
            backgroundColor: "#ff5c93",
            borderWidth: 2,
            borderColor: "#121016",
            alignItems: "center",
            justifyContent: "center",
          }}
          clickAction="OPEN_URI"
          clickActionData={{ uri: "calmnote://quick-add" }}
        >
          <TextWidget text="+" style={{ fontSize: 18, fontWeight: "700", color: "#121016" }} />
        </FlexWidget>
      </FlexWidget>
      {notes.length === 0 && tasks.length === 0 && (
        <TextWidget text={labels.empty} style={{ fontSize: 13, color: "#6b6577", marginTop: 6 }} />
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
            style={{ fontSize: 18, color: "#c2185b", paddingRight: 8 }}
            clickAction={CHECK_TASK_ACTION}
            clickActionData={{ taskId: task.id }}
          />
          <FlexWidget
            style={{ flexDirection: "column", flex: 1 }}
            clickAction="OPEN_URI"
            clickActionData={{ uri: `calmnote://task/${task.id}` }}
          >
            <TextWidget text={task.title} maxLines={1} style={{ fontSize: 14, color: "#121016" }} />
            {task.time !== "" && (
              <TextWidget
                text={task.time}
                maxLines={1}
                style={{ fontSize: 12, color: task.late ? "#c42b38" : "#6d28d9" }}
              />
            )}
          </FlexWidget>
        </FlexWidget>
      ))}
      {(snapshot?.tasksOpen ?? 0) > tasks.length && (
        <TextWidget
          text={labels.more.replace("{count}", String((snapshot?.tasksOpen ?? 0) - tasks.length))}
          style={{ fontSize: 12, color: "#6b6577", marginTop: 2 }}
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
            style={{ fontSize: 13, fontWeight: "600", color: "#6d28d9" }}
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
                style={{ fontSize: 16, color: "#6d28d9", paddingRight: 8 }}
                clickAction={CHECK_ACTION}
                clickActionData={{ noteId: n.id, key: item.key }}
              />
              <TextWidget
                text={item.text}
                maxLines={1}
                style={{ fontSize: 13, color: "#121016" }}
              />
            </FlexWidget>
          ))}
          {n.openCount > n.open.length && (
            <TextWidget
              text={labels.more.replace("{count}", String(n.openCount - n.open.length))}
              style={{ fontSize: 12, color: "#6b6577", marginTop: 2 }}
            />
          )}
        </FlexWidget>
      ))}
    </FlexWidget>
  );
}
