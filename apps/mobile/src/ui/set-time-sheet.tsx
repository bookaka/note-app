/** "Set time": a small sheet with the day, time, repeat and reminder of one task, opened from its menu. */
import { useState } from "react";
import { Alert, Modal, Pressable, StyleSheet, View } from "react-native";
import { Text } from "./text";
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
        <View style={styles.top}>
          <Text
            style={{ flex: 1, fontSize: 17, fontWeight: "700", color: p.text }}
            numberOfLines={1}
          >
            {task.title}
          </Text>
          <Pressable
            onPress={save}
            accessibilityRole="button"
            style={[styles.save, { backgroundColor: p.pink, borderColor: INK }]}
          >
            <Text style={{ fontSize: 15, fontWeight: "700", color: INK }}>{t("save")}</Text>
          </Pressable>
        </View>
        <TimeFields value={when} onChange={setWhen} today={today} />
      </Sheet>
    </Modal>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: "row", alignItems: "center", gap: 12 },
  save: { paddingHorizontal: 20, paddingVertical: 8, borderRadius: 14, borderWidth: 2 },
});
