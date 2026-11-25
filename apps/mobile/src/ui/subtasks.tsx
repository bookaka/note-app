/** The steps of a task (P14): a small checklist inside the task's sheet. */
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useStore, useStoreQuery, useT } from "../store/provider";
import { Icon } from "./icon";
import { Check } from "./kit";
import { Text, TextInput } from "./text";
import { usePalette } from "./theme";

export function Subtasks({ parentId, today }: { parentId: string; today: string }) {
  const p = usePalette();
  const { t } = useT();
  const store = useStore();
  const steps = useStoreQuery((s) => s.subtasksOf(parentId));
  const [text, setText] = useState("");

  const add = () => {
    const title = text.trim();
    if (title === "") return;
    try {
      store.createTask({ title, parentId });
      setText("");
    } catch {
      // the parent is gone; nothing to add to
    }
  };

  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: 13, color: p.textMuted, paddingLeft: 4 }}>{t("stepsLabel")}</Text>
      {steps.map((s) => (
        <View key={s.id} style={styles.step}>
          <Check
            done={s.doneDay !== null}
            label={s.title}
            onPress={() => store.setTaskDone(s.id, s.doneDay === null, today)}
          />
          <Text
            style={{
              flex: 1,
              fontSize: 15,
              color: s.doneDay ? p.textFaint : p.text,
              textDecorationLine: s.doneDay ? "line-through" : "none",
            }}
          >
            {s.title}
          </Text>
          <Pressable
            onPress={() => store.deleteTask(s.id)}
            accessibilityRole="button"
            accessibilityLabel={t("deleteStep")}
            hitSlop={10}
          >
            <Icon name="x" size={16} color={p.textFaint} />
          </Pressable>
        </View>
      ))}
      <View style={[styles.add, { backgroundColor: p.fill }]}>
        <Icon name="plus" size={16} color={p.textMuted} />
        <TextInput
          style={{ flex: 1, fontSize: 15, color: p.text, paddingVertical: 0 }}
          value={text}
          onChangeText={setText}
          onSubmitEditing={add}
          returnKeyType="done"
          blurOnSubmit={false}
          placeholder={t("addStep")}
          placeholderTextColor={p.textFaint}
          accessibilityLabel={t("addStep")}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  step: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 4 },
  add: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 42,
    borderRadius: 14,
    paddingHorizontal: 14,
  },
});
