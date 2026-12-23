/** A dialog to pick one thing from a list by name, with a field to narrow the list. */
import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useT } from "../store/provider";
import { GrabArea, GrabHandle, SwipeDownModal } from "../ui/swipe-dismiss";
import { Text, TextInput } from "../ui/text";
import { usePalette } from "../ui/theme";
import { dialogStyles, useDialogBox } from "./name-dialog";

export interface Choice {
  id: string;
  label: string;
  /** How far to set the row in, for a tree. */
  depth?: number;
}

/** Mount it when it opens and drop it when it closes, so the search starts empty each time. */
export function PickerDialog(p: {
  title: string;
  /** The rows for what is typed ("" when nothing is). */
  choices: (query: string) => Choice[];
  /** A row above the others while nothing is typed (the top level of the folders). */
  first?: { label: string; onPick: () => void };
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const pal = usePalette();
  const box = useDialogBox();
  const [query, setQuery] = useState("");
  const rows = p.choices(query);
  const typed = query.trim() !== "";
  const pick = (run: () => void) => {
    p.onClose();
    run();
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={p.onClose}>
      <SwipeDownModal onClose={p.onClose} handleOnly>
        <View style={dialogStyles.backdrop}>
          <View style={[dialogStyles.box, styles.box, box]}>
            <GrabArea>
              <GrabHandle />
              <Text style={styles.title}>{p.title}</Text>
            </GrabArea>
            <TextInput
              style={[styles.search, { color: pal.text, backgroundColor: pal.fill }]}
              value={query}
              onChangeText={setQuery}
              placeholder={t("pickerSearch")}
              placeholderTextColor={pal.textFaint}
              accessibilityLabel={t("pickerSearch")}
              autoCorrect={false}
              returnKeyType="search"
            />
            <ScrollView keyboardShouldPersistTaps="handled">
              {p.first && !typed && (
                <Pressable
                  style={styles.row}
                  accessibilityRole="button"
                  onPress={() => pick(p.first!.onPick)}
                >
                  <Text>{p.first.label}</Text>
                </Pressable>
              )}
              {rows.map((r) => (
                <Pressable
                  key={r.id}
                  accessibilityRole="button"
                  style={[styles.row, { paddingLeft: (r.depth ?? 0) * 16 }]}
                  onPress={() => pick(() => p.onPick(r.id))}
                >
                  <Text numberOfLines={1}>{r.label}</Text>
                </Pressable>
              ))}
              {typed && rows.length === 0 && (
                <Text style={[styles.row, { color: pal.textMuted }]}>{t("pickerNone")}</Text>
              )}
            </ScrollView>
            <Pressable style={styles.row} accessibilityRole="button" onPress={p.onClose}>
              <Text style={styles.cancel}>{t("cancel")}</Text>
            </Pressable>
          </View>
        </View>
      </SwipeDownModal>
    </Modal>
  );
}

const styles = StyleSheet.create({
  box: { maxHeight: "80%" },
  title: { fontSize: 17, fontWeight: "600", marginBottom: 8 },
  search: { height: 44, borderRadius: 12, paddingHorizontal: 12, fontSize: 15, marginBottom: 4 },
  row: { minHeight: 44, paddingVertical: 11 },
  cancel: { opacity: 0.6 },
});
