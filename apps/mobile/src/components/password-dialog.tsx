/** Change password: the current one and the new one twice (12 to 72 bytes, the server's rule). */
import { SwipeDownModal } from "../ui/swipe-dismiss";
import { useState } from "react";
import { Alert, Modal, Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../ui/text";
import { errorKey } from "../errors";
import type { MessageKey } from "../i18n";
import { newPasswordProblem } from "../password-rule";
import { useT } from "../store/provider";
import { useSession } from "../sync/provider";
import { dialogStyles, useDialogBox } from "./name-dialog";

export function PasswordDialog(p: { visible: boolean; onClose: () => void }) {
  const { t } = useT();
  const box = useDialogBox();
  const { session } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setCurrent("");
    setNext("");
    setAgain("");
    setError(null);
    p.onClose();
  };
  const submit = async () => {
    const problem = newPasswordProblem(next, again);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    try {
      await session.changePassword(current, next);
      close();
      Alert.alert(t("passwordChanged"));
    } catch (e) {
      setError(errorKey(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal visible={p.visible} transparent animationType="fade" onRequestClose={close}>
      <SwipeDownModal onClose={close}>
        <View style={styles.backdrop}>
          <View style={[styles.box, box]}>
            <Text style={styles.title}>{t("changePassword")}</Text>
            <TextInput
              style={styles.input}
              value={current}
              onChangeText={setCurrent}
              placeholder={t("currentPassword")}
              secureTextEntry
              autoFocus
            />
            <TextInput
              style={styles.input}
              value={next}
              onChangeText={setNext}
              placeholder={t("newPassword")}
              secureTextEntry
            />
            <TextInput
              style={styles.input}
              value={again}
              onChangeText={setAgain}
              placeholder={t("repeatPassword")}
              secureTextEntry
            />
            <Text style={styles.hint}>{t("passwordRule")}</Text>
            {error !== null && <Text style={styles.error}>{t(error)}</Text>}
            <View style={styles.buttons}>
              <Pressable onPress={close} style={styles.button}>
                <Text>{t("cancel")}</Text>
              </Pressable>
              <Pressable onPress={() => void submit()} style={styles.button} disabled={busy}>
                <Text style={styles.primary}>{t("save")}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </SwipeDownModal>
    </Modal>
  );
}

const styles = StyleSheet.create({
  ...dialogStyles,
  title: { fontSize: 17, fontWeight: "600", marginBottom: 12 },
  input: {
    borderWidth: 1,
    borderColor: "rgba(127,127,127,0.5)",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 8,
  },
  hint: { opacity: 0.6, fontSize: 12 },
  error: { color: "#e5564a", marginTop: 8 },
  buttons: { flexDirection: "row", justifyContent: "flex-end", marginTop: 16 },
  button: { paddingHorizontal: 12, paddingVertical: 8 },
  primary: { fontWeight: "600", color: "#6E78D6" },
});
