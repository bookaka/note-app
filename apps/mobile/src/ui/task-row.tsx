/** One task in a list (P14): the tick, the title, and a line of time, reminder, repeat and source. */
import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { isDoneOn, rangeLabel } from "../tasks/dates";
import { relativeDay } from "../tasks/format";
import { completeTask } from "../tasks/link";
import type { Task } from "../tasks/model";
import { useStore, useStoreQuery, useT } from "../store/provider";
import { Icon } from "./icon";
import { Check } from "./kit";
import { usePalette } from "./theme";

export function remindText(t: ReturnType<typeof useT>["t"], min: number): string {
  if (min === 0) return t("remindAtStart");
  if (min % 1440 === 0) return t("remindDays", { n: min / 1440 });
  if (min % 60 === 0) return t("remindHours", { n: min / 60 });
  return t("remindMinutes", { n: min });
}

export function TaskRow({
  task,
  today,
  showDay,
}: {
  task: Task;
  today: string;
  showDay?: boolean;
}) {
  const p = usePalette();
  const store = useStore();
  const { t, lang } = useT();
  const done = isDoneOn(task, today);
  const overdue = task.repeat === "none" && task.day !== null && task.day < today && !done;
  const noteTitle = useStoreQuery((s) => (task.noteId ? s.getNote(task.noteId)?.title : undefined));
  const time = rangeLabel(task, lang);
  const day = task.day !== null && (showDay || overdue) ? relativeDay(lang, task.day, today) : "";
  const when = [day, time].filter(Boolean).join(", ");
  const source = noteTitle !== undefined ? noteTitle || t("untitled") : task.list;

  return (
    <Pressable
      onPress={() => router.push(`/task/${task.id}`)}
      accessibilityRole="button"
      accessibilityLabel={task.title}
      style={styles.row}
    >
      <Check
        done={done}
        tone={overdue ? "danger" : task.startMin !== null ? "accent" : undefined}
        label={task.title}
        onPress={() => completeTask(store, task, !done, today)}
      />
      <View style={styles.main}>
        <Text
          style={[
            styles.title,
            {
              color: done ? p.textFaint : p.text,
              textDecorationLine: done ? "line-through" : "none",
            },
          ]}
          numberOfLines={2}
        >
          {task.title}
        </Text>
        {(when !== "" || task.remindMin !== null || task.repeat !== "none" || source !== "") && (
          <View style={styles.meta}>
            {when !== "" && (
              <Text
                style={{ fontSize: 12, fontWeight: "600", color: overdue ? p.danger : p.accent }}
              >
                {when}
              </Text>
            )}
            {task.remindMin !== null && !done && (
              <View style={styles.inline}>
                <Icon name="bell" size={11} color={p.textFaint} />
                <Text style={[styles.faint, { color: p.textFaint }]}>
                  {remindText(t, task.remindMin)}
                </Text>
              </View>
            )}
            {task.repeat !== "none" && <Icon name="repeat" size={11} color={p.textFaint} />}
            {source !== "" && (
              <View style={styles.inline}>
                {noteTitle !== undefined && <Icon name="file-text" size={11} color={p.textFaint} />}
                <Text style={[styles.faint, { color: p.textFaint }]} numberOfLines={1}>
                  {source}
                </Text>
              </View>
            )}
          </View>
        )}
      </View>
      {task.priority && !done && <Icon name="flag" size={14} color={p.warn} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  main: { flex: 1, gap: 3 },
  title: { fontSize: 15, fontWeight: "500" },
  meta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  inline: { flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1 },
  faint: { fontSize: 12 },
});
