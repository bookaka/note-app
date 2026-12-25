/** On the Checklist while a focus session is running or paused: the time left, and the way back to it. */
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import { useStoreQuery, useT } from "../store/provider";
import { clock, readSession, secondsLeft } from "../tasks/focus-timer";
import type { Task } from "../tasks/model";
import { Icon } from "./icon";
import { Text } from "./text";
import { usePalette } from "./theme";

export function FocusPill({ tasks }: { tasks: Task[] }) {
  const p = usePalette();
  const { t } = useT();
  const raw = useStoreQuery((s) => s.getSetting("focusSession"));
  const [now, setNow] = useState(Date.now());
  const kept = readSession(raw, now);
  const task = kept && tasks.find((x) => x.id === kept.taskId);
  const ticking = task != null && kept !== null && kept.endsAt !== null;
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ticking, raw]);
  if (!kept || !task || task.doneDay !== null) return null;
  const left = kept.endsAt === null ? kept.left : secondsLeft(kept.endsAt, now);
  return (
    <Pressable
      onPress={() => router.push({ pathname: "/focus", params: { id: task.id } })}
      accessibilityRole="button"
      accessibilityLabel={`${t("webFocusTitle")}: ${task.title}`}
      style={[styles.row, { backgroundColor: p.accent }]}
    >
      <Icon name={kept.endsAt === null ? "pause" : "clock"} size={18} color={p.onAccent} />
      <Text style={{ flex: 1, fontWeight: "600", color: p.onAccent }} numberOfLines={1}>
        {task.title}
      </Text>
      <Text style={{ fontWeight: "700", color: p.onAccent, fontVariant: ["tabular-nums"] }}>
        {clock(left)}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 16,
    borderRadius: 18,
  },
});
