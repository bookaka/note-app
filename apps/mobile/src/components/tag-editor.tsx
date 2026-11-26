/** Edit a note's tags: remove with ×, add by typing (existing tags are suggested). */
import { GrabArea, GrabHandle, SwipeDownModal } from "../ui/swipe-dismiss";
import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../ui/text";
import { errorKey } from "../errors";
import { useStore, useStoreQuery, useT } from "../store/provider";
import { fold } from "../store/text";
import { dialogStyles, useDialogBox } from "./name-dialog";

export function TagEditor(p: { visible: boolean; noteId: string; onClose: () => void }) {
  const { t } = useT();
  const box = useDialogBox();
  const store = useStore();
  const tags = useStoreQuery((s) => s.getNote(p.noteId)?.tags ?? []);
  const all = useStoreQuery((s) => s.listTags());
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = (next: string[]) => {
    try {
      store.updateNote(p.noteId, { tags: next });
      setError(null);
    } catch (e) {
      setError(t(errorKey(e)));
    }
  };
  const add = (tag: string) => {
    if (tag.trim() === "") return;
    save([...tags, tag]);
    setText("");
  };
  const typed = fold(text);
  const suggestions = all
    .map((x) => x.tag)
    .filter((tag) => !tags.includes(tag) && (typed === "" || fold(tag).includes(typed)))
    .slice(0, 8);
  return (
    <Modal visible={p.visible} transparent animationType="fade" onRequestClose={p.onClose}>
      <SwipeDownModal onClose={p.onClose} handleOnly>
        <View style={dialogStyles.backdrop}>
          <View style={[dialogStyles.box, box]}>
            <GrabArea>
              <GrabHandle />
              <Text style={styles.title}>{t("editTags")}</Text>
            </GrabArea>
            <View style={styles.chips}>
              {tags.map((tag) => (
                <Pressable
                  key={tag}
                  style={styles.chip}
                  onPress={() => save(tags.filter((x) => x !== tag))}
                >
                  <Text>#{tag} ×</Text>
                </Pressable>
              ))}
            </View>
            <TextInput
              style={styles.input}
              value={text}
              onChangeText={setText}
              placeholder={t("addTag")}
              onSubmitEditing={() => add(text)}
              maxLength={64}
              autoCapitalize="none"
              blurOnSubmit={false}
            />
            <ScrollView horizontal style={styles.suggestions} keyboardShouldPersistTaps="handled">
              {suggestions.map((tag) => (
                <Pressable key={tag} style={styles.chip} onPress={() => add(tag)}>
                  <Text>＋ #{tag}</Text>
                </Pressable>
              ))}
            </ScrollView>
            {error !== null && <Text style={styles.error}>{error}</Text>}
            <Pressable style={styles.done} onPress={p.onClose}>
              <Text style={styles.doneText}>{t("done")}</Text>
            </Pressable>
          </View>
        </View>
      </SwipeDownModal>
    </Modal>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 17, fontWeight: "600", marginBottom: 12 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: "rgba(127,127,127,0.15)",
    marginRight: 6,
  },
  input: {
    borderWidth: 1,
    borderColor: "rgba(127,127,127,0.5)",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  suggestions: { marginTop: 8, maxHeight: 40 },
  error: { color: "#e5564a", marginTop: 8 },
  done: { alignSelf: "flex-end", paddingHorizontal: 12, paddingVertical: 8, marginTop: 8 },
  doneText: { fontWeight: "600", color: "#6E78D6" },
});
