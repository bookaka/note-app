/**
 * Sign-in with email and password. Development builds also show the server address. After a
 * sign-in, if this device has notes made before signing in, the upload dialog asks about them.
 */
import { router } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { GuestUploadDialog, hasGuestRows } from "../src/components/guest-upload-dialog";
import { errorKey } from "../src/errors";
import type { MessageKey } from "../src/i18n";
import { useStore, useT } from "../src/store/provider";
import { serverUrl, useSession } from "../src/sync/provider";

export default function SignInScreen() {
  const { t } = useT();
  const store = useStore();
  const { session, email: knownEmail, setServerUrl } = useSession();
  const [email, setEmail] = useState(knownEmail ?? "");
  const [password, setPassword] = useState("");
  const [server, setServer] = useState(() => serverUrl(store.getSetting("serverUrl")));
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [askUpload, setAskUpload] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (__DEV__) setServerUrl(server);
      await session.signIn(email, password);
      setPassword("");
      if (hasGuestRows(store.spaceCounts("guest"))) setAskUpload(true);
      else router.back();
    } catch (e) {
      setError(errorKey(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.screen}>
      <Text style={styles.title}>{t("signIn")}</Text>
      {__DEV__ && (
        <TextInput
          style={styles.input}
          value={server}
          onChangeText={setServer}
          placeholder={t("serverAddress")}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />
      )}
      <TextInput
        style={styles.input}
        value={email}
        onChangeText={setEmail}
        placeholder={t("email")}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        autoComplete="email"
      />
      <TextInput
        style={styles.input}
        value={password}
        onChangeText={setPassword}
        placeholder={t("password")}
        secureTextEntry
        autoComplete="password"
        onSubmitEditing={() => void submit()}
      />
      {error !== null && <Text style={styles.error}>{t(error)}</Text>}
      <Pressable
        style={[styles.button, busy && styles.busy]}
        onPress={() => void submit()}
        disabled={busy}
        accessibilityRole="button"
      >
        <Text style={styles.buttonText}>{t("signIn")}</Text>
      </Pressable>
      <GuestUploadDialog
        visible={askUpload}
        onClose={() => {
          setAskUpload(false);
          router.back();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 24, gap: 12, justifyContent: "center" },
  title: { fontSize: 22, fontWeight: "600", marginBottom: 8 },
  input: {
    borderWidth: 1,
    borderColor: "#ccc",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  error: { color: "#c62828" },
  button: {
    backgroundColor: "#3b6cff",
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: "center",
    marginTop: 8,
  },
  busy: { opacity: 0.6 },
  buttonText: { color: "white", fontWeight: "600" },
});
