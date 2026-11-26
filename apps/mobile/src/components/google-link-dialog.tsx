/**
 * Linking Google to the signed-in account (P11): the server asks for the password again, then the
 * Google page opens; afterwards "Sign in with Google" works for this account.
 */
import { SwipeDownModal } from "../ui/swipe-dismiss";
import { useState } from "react";
import { Alert, Modal, Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../ui/text";
import { errorKey } from "../errors";
import type { MessageKey } from "../i18n";
import { useT } from "../store/provider";
import { ApiError } from "../sync/api";
import { GOOGLE_REDIRECT } from "../sync/google";
import { useSession } from "../sync/provider";
import { newPkce, runGoogle } from "../sync/use-google";
import { dialogStyles, useDialogBox } from "./name-dialog";

export function GoogleLinkDialog(p: { visible: boolean; onClose: () => void }) {
  const { t } = useT();
  const box = useDialogBox();
  const { session } = useSession();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setPassword("");
    setError(null);
    p.onClose();
  };
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const pkce = await newPkce();
      const url = await session.googleLinkStart(GOOGLE_REDIRECT, pkce.challenge, password);
      const back = await runGoogle(url);
      if (back.kind === "cancel") return;
      if (back.kind !== "link") {
        setError("googleFailed");
        return;
      }
      await session.googleLinkComplete(back.code, pkce.verifier);
      close();
      Alert.alert(t("googleLinked"));
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 404
          ? "googleUnavailable"
          : e instanceof ApiError && e.status === 409
            ? "googleAlreadyLinked"
            : errorKey(e),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal visible={p.visible} transparent animationType="fade" onRequestClose={close}>
      <SwipeDownModal onClose={close}>
        <View style={styles.backdrop}>
          <View style={[styles.box, box]}>
            <Text style={styles.title}>{t("linkGoogle")}</Text>
            <Text style={styles.hint}>{t("linkGoogleHint")}</Text>
            <TextInput
              style={styles.input}
              value={password}
              onChangeText={setPassword}
              placeholder={t("currentPassword")}
              secureTextEntry
              autoFocus
              onSubmitEditing={() => void submit()}
            />
            {error !== null && <Text style={styles.error}>{t(error)}</Text>}
            <View style={styles.buttons}>
              <Pressable onPress={close} style={styles.button}>
                <Text>{t("cancel")}</Text>
              </Pressable>
              <Pressable
                onPress={() => void submit()}
                style={styles.button}
                disabled={busy || !password}
              >
                <Text style={styles.primary}>{t("continue")}</Text>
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
  hint: { opacity: 0.7, marginBottom: 12 },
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
