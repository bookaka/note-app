/** A small dialog that asks for a name (Android has no prompt). Errors from onSubmit are shown. */
import { SwipeDownModal } from "../ui/swipe-dismiss";
import { useState } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { usePalette } from "../ui/theme";
import { Text, TextInput } from "../ui/text";
import { errorKey } from "../errors";
import { useT } from "../store/provider";

export function NameDialog(p: {
  visible: boolean;
  title: string;
  initial?: string;
  /** Shown while the field is empty (default: the folder name hint). */
  placeholder?: string;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const box = useDialogBox();
  const [name, setName] = useState(p.initial ?? "");
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    try {
      p.onSubmit(name);
      setError(null);
      p.onClose();
    } catch (e) {
      setError(t(errorKey(e)));
    }
  };
  return (
    <Modal visible={p.visible} transparent animationType="fade" onRequestClose={p.onClose}>
      <SwipeDownModal onClose={p.onClose}>
        <View style={styles.backdrop}>
          <View style={[styles.box, box]}>
            <Text style={styles.title}>{p.title}</Text>
            <TextInput
              style={styles.input}
              value={name}
              onChangeText={setName}
              placeholder={p.placeholder ?? t("folderName")}
              autoFocus
              onSubmitEditing={submit}
            />
            {error !== null && <Text style={styles.error}>{error}</Text>}
            <View style={styles.buttons}>
              <Pressable onPress={p.onClose} style={styles.button}>
                <Text>{t("cancel")}</Text>
              </Pressable>
              <Pressable onPress={submit} style={styles.button}>
                <Text style={styles.primary}>{t("save")}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </SwipeDownModal>
    </Modal>
  );
}

export const dialogStyles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "center", padding: 24 },
  box: { backgroundColor: "#FFFFFF", borderRadius: 12, padding: 16 },
});

const styles = StyleSheet.create({
  ...dialogStyles,
  title: { fontSize: 17, fontWeight: "600", marginBottom: 12 },
  input: {
    borderWidth: 1,
    borderColor: "rgba(127,127,127,0.5)",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  error: { color: "#e5564a", marginTop: 8 },
  buttons: { flexDirection: "row", justifyContent: "flex-end", marginTop: 16 },
  button: { paddingHorizontal: 12, paddingVertical: 8 },
  primary: { fontWeight: "600", color: "#6E78D6" },
});

/** The box of a dialog in the theme's surface color. */
export function useDialogBox() {
  const p = usePalette();
  return { backgroundColor: p.surface };
}
