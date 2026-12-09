/**
 * Delete the account for good (Google Play asks for it inside the app): the email typed again and
 * the password, so a stray tap cannot do it. On success this device is wiped and signed out.
 */
import { SwipeDownModal } from "../ui/swipe-dismiss";
import { useState } from "react";
import { Alert, Modal, Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../ui/text";
import { clearConversations } from "../sync/chat-history-store";
import { errorKey } from "../errors";
import type { MessageKey } from "../i18n";
import { useT } from "../store/provider";
import { useSession } from "../sync/provider";
import { dialogStyles, useDialogBox } from "./name-dialog";

export function DeleteAccountDialog(p: { visible: boolean; onClose: () => void }) {
  const { t } = useT();
  const box = useDialogBox();
  const { session } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setEmail("");
    setPassword("");
    setError(null);
    p.onClose();
  };
  const submit = async () => {
    if (email.trim().toLowerCase() !== (session.email ?? "").toLowerCase()) {
      setError("deleteAccountEmailWrong");
      return;
    }
    setBusy(true);
    try {
      await session.eraseAccount(email.trim(), password);
      await clearConversations();
      close();
      Alert.alert(t("accountDeleted"));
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
            <Text style={styles.title}>{t("deleteAccount")}</Text>
            <Text style={styles.hint}>{t("deleteAccountWarning")}</Text>
            <TextInput
              style={styles.input}
              value={email}
              onChangeText={setEmail}
              placeholder={t("deleteAccountEmail")}
              autoCapitalize="none"
              keyboardType="email-address"
              autoCorrect={false}
            />
            <TextInput
              style={styles.input}
              value={password}
              onChangeText={setPassword}
              placeholder={t("currentPassword")}
              secureTextEntry
            />
            {error !== null && <Text style={styles.error}>{t(error)}</Text>}
            <View style={styles.buttons}>
              <Pressable onPress={close} style={styles.button}>
                <Text>{t("cancel")}</Text>
              </Pressable>
              <Pressable
                onPress={() => void submit()}
                style={styles.button}
                disabled={busy || email.trim() === "" || password === ""}
              >
                <Text style={styles.danger}>{t("deleteAccountConfirm")}</Text>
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
  title: { fontSize: 17, fontWeight: "600", marginBottom: 8 },
  input: {
    borderWidth: 1,
    borderColor: "rgba(127,127,127,0.5)",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginTop: 8,
  },
  hint: { opacity: 0.7, fontSize: 13, marginBottom: 4 },
  error: { color: "#e5564a", marginTop: 8 },
  buttons: { flexDirection: "row", justifyContent: "flex-end", marginTop: 16 },
  button: { paddingHorizontal: 12, paddingVertical: 8 },
  danger: { fontWeight: "600", color: "#e5564a" },
});
