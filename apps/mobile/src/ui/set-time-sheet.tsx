/** "Set time": a small sheet with the day, time, repeat and reminder of one task, opened from its menu. */
import { useState } from "react";
import { Alert, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { errorKey } from "../errors";
import { useStore, useT } from "../store/provider";
import type { TimeValue } from "../tasks/edit";
import type { Task } from "../tasks/model";
import { Sheet } from "./sheet";
import { TimeFields } from "./time-fields";
import { usePalette } from "./theme";

const INK = "#121016";

export function SetTimeSheet({
  task,
  today,
  onClose,
}: {
  task: Task;
  today: string;
  onClose: () => void;
}) {
  const p = usePalette();
  const store = useStore();
  const { t } = useT();
  const [when, setWhen] = useState<TimeValue>({
    day: task.day,
    startMin: task.startMin,
    endMin: task.endMin,
    remindMin: task.remindMin,
    repeat: task.repeat,
  });
  const save = () => {
    try {
      store.updateTask(task.id, when);
      onClose();
    } catch (e) {
      Alert.alert(t(errorKey(e)));
    }
  };
  return (
    <Modal transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <Sheet onClose={onClose} scroll>
        <Text style={{ fontSize: 17, fontWeight: "700", color: p.text }} numberOfLines={1}>
          {task.title}
        </Text>
        <TimeFields value={when} onChange={setWhen} today={today} />
        <View style={styles.bottom}>
          <Pressable onPress={onClose} accessibilityRole="button" style={{ padding: 10 }}>
            <Text style={{ fontSize: 15, color: p.textMuted }}>{t("cancel")}</Text>
          </Pressable>
          <Pressable
            onPress={save}
            accessibilityRole="button"
            style={[styles.save, { backgroundColor: p.pink, borderColor: INK }]}
          >
            <Text style={{ fontSize: 15, fontWeight: "700", color: INK }}>{t("save")}</Text>
          </Pressable>
        </View>
      </Sheet>
    </Modal>
  );
}

const styles = StyleSheet.create({
  bottom: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  save: { paddingHorizontal: 22, paddingVertical: 10, borderRadius: 14, borderWidth: 2 },
});
