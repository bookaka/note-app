/**
 * Sign-in with email and password, or "I have an invitation": a team invitation code, an email and
 * a new password create the account and sign in. Development builds also show the server address.
 * After either, if this device has notes made before signing in, the upload dialog asks about them.
 */
import { type Palette, usePalette } from "../src/ui/theme";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../src/ui/text";
import { GuestUploadDialog, hasGuestRows } from "../src/components/guest-upload-dialog";
import { errorKey } from "../src/errors";
import type { MessageKey } from "../src/i18n";
import { newPasswordProblem } from "../src/password-rule";
import { useStore, useT } from "../src/store/provider";
import { ApiError } from "../src/sync/api";
import { GOOGLE_REDIRECT } from "../src/sync/google";
import { serverUrl, useSession } from "../src/sync/provider";
import { newPkce, runGoogle } from "../src/sync/use-google";
import { TeamsClient, extractCode } from "../src/sync/teams";

export default function SignInScreen() {
  const styles = useStyles();
  const { t } = useT();
  const store = useStore();
  const { session, api, email: knownEmail, setServerUrl } = useSession();
  const [invited, setInvited] = useState(false);
  const [code, setCode] = useState("");
  const [again, setAgain] = useState("");
  const [teamName, setTeamName] = useState<string | null>(null);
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
      if (invited) {
        const c = extractCode(code);
        if (!c) {
          setError("invalidCode");
          return;
        }
        const problem = newPasswordProblem(password, again);
        if (problem) {
          setError(problem);
          return;
        }
        await session.acceptInvitation(c, email, password);
      } else {
        await session.signIn(email, password);
      }
      setPassword("");
      setAgain("");
      if (hasGuestRows(store.spaceCounts("guest"))) setAskUpload(true);
      else router.back();
    } catch (e) {
      setError(errorKey(e));
    } finally {
      setBusy(false);
    }
  };

  // P11: Google sign-in through the server (only an account already linked to Google).
  const google = async () => {
    setBusy(true);
    setError(null);
    try {
      if (__DEV__) setServerUrl(server);
      const pkce = await newPkce();
      const back = await runGoogle(await session.googleStart(GOOGLE_REDIRECT, pkce.challenge));
      if (back.kind === "cancel") return;
      if (back.kind !== "code") {
        setError(
          back.kind === "error" && back.error === "sign_in_refused"
            ? "googleNotLinked"
            : "googleFailed",
        );
        return;
      }
      await session.signInWithGoogle(back.code, pkce.verifier);
      if (hasGuestRows(store.spaceCounts("guest"))) setAskUpload(true);
      else router.back();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? "googleUnavailable" : errorKey(e));
    } finally {
      setBusy(false);
    }
  };

  // Shows which team a pasted code is for (and says at once when it is not valid).
  const checkCode = () => {
    const c = extractCode(code);
    setTeamName(null);
    if (!c) return;
    if (__DEV__) setServerUrl(server);
    new TeamsClient(api).preview(c).then(
      (p) => setTeamName(p.team_name),
      (e: unknown) => setError(errorKey(e)),
    );
  };

  return (
    <View style={styles.screen}>
      <Text style={styles.title}>{t(invited ? "createAccount" : "signIn")}</Text>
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
      {invited && (
        <TextInput
          style={styles.input}
          value={code}
          onChangeText={(v) => {
            setCode(v);
            setTeamName(null);
          }}
          onBlur={checkCode}
          placeholder={t("invitationCode")}
          autoCapitalize="none"
          autoCorrect={false}
        />
      )}
      {invited && teamName !== null && (
        <Text style={styles.hint}>{t("joiningTeam", { team: teamName })}</Text>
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
        placeholder={t(invited ? "newPassword" : "password")}
        secureTextEntry
        autoComplete={invited ? "new-password" : "password"}
        onSubmitEditing={() => void submit()}
      />
      {invited && (
        <TextInput
          style={styles.input}
          value={again}
          onChangeText={setAgain}
          placeholder={t("repeatPassword")}
          secureTextEntry
          autoComplete="new-password"
          onSubmitEditing={() => void submit()}
        />
      )}
      {invited && <Text style={styles.hint}>{t("passwordRule")}</Text>}
      {error !== null && <Text style={styles.error}>{t(error)}</Text>}
      <Pressable
        style={[styles.button, busy && styles.busy]}
        onPress={() => void submit()}
        disabled={busy}
        accessibilityRole="button"
      >
        <Text style={styles.buttonText}>{t(invited ? "createAccount" : "signIn")}</Text>
      </Pressable>
      {!invited && (
        <Pressable
          style={[styles.google, busy && styles.busy]}
          onPress={() => void google()}
          disabled={busy}
          accessibilityRole="button"
        >
          <Text style={styles.googleText}>{t("signInWithGoogle")}</Text>
        </Pressable>
      )}
      <Pressable
        style={styles.switch}
        onPress={() => {
          setInvited(!invited);
          setError(null);
        }}
        accessibilityRole="button"
      >
        <Text style={styles.link}>{t(invited ? "haveAccount" : "haveInvitation")}</Text>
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

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    google: {
      borderWidth: 1,
      borderColor: p.border,
      borderRadius: 8,
      paddingVertical: 12,
      alignItems: "center",
    },
    googleText: { fontWeight: "600" },
    screen: { flex: 1, padding: 24, gap: 12, justifyContent: "center" },
    title: { fontSize: 22, fontWeight: "600", marginBottom: 8 },
    input: {
      borderWidth: 1,
      borderColor: p.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    error: { color: p.danger },
    hint: { opacity: 0.7 },
    switch: { alignItems: "center", paddingVertical: 8 },
    link: { color: p.accent },
    button: {
      backgroundColor: p.accent,
      borderRadius: 8,
      paddingVertical: 12,
      alignItems: "center",
      marginTop: 8,
    },
    busy: { opacity: 0.6 },
    buttonText: { color: p.onAccent, fontWeight: "600" },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
