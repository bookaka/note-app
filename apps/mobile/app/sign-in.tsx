/**
 * Sign-in with email and password, or "I have an invitation": a team invitation code, an email and
 * a new password create the account and sign in. When the server can send email, a new account or a
 * forgotten password goes through a link that opens on the web; then the person signs in here. Development builds also show the server address.
 * After either, if this device has notes made before signing in, the upload dialog asks about them.
 */
import { type Palette, usePalette } from "../src/ui/theme";
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../src/ui/text";
import { GuestUploadDialog, hasGuestRows } from "../src/components/guest-upload-dialog";
import { errorKey } from "../src/errors";
import type { MessageKey } from "../src/i18n";
import { newPasswordProblem } from "../src/password-rule";
import { useStore, useT } from "../src/store/provider";
import { ApiError } from "../src/sync/api";
import { GOOGLE_REDIRECT } from "../src/sync/google";
import type { AuthOptions } from "../src/sync/session";
import { serverUrl, useSession } from "../src/sync/provider";
import { newPkce, runGoogle } from "../src/sync/use-google";
import { TeamsClient, extractCode } from "../src/sync/teams";

type Mode = "sign-in" | "invited" | "sign-up" | "reset";
const TITLE: Record<Mode, MessageKey> = {
  "sign-in": "signIn",
  invited: "createAccount",
  "sign-up": "createAccount",
  reset: "forgotTitle",
};

export default function SignInScreen() {
  const styles = useStyles();
  const { t, lang } = useT();
  const store = useStore();
  const { session, api, email: knownEmail, setServerUrl } = useSession();
  // sign in; an account with an invitation code; or an email with a link (new account, new password)
  const [mode, setMode] = useState<Mode>("sign-in");
  const invited = mode === "invited";
  const byEmail = mode === "sign-up" || mode === "reset";
  const [sent, setSent] = useState(false);
  const [options, setOptions] = useState<AuthOptions | null>(null);
  useEffect(() => {
    let here = true;
    void session.authOptions().then((o) => here && setOptions(o));
    return () => {
      here = false;
    };
  }, [session]);
  const go = (to: Mode) => {
    setMode(to);
    setSent(false);
    setError(null);
  };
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
      if (byEmail) {
        await session.requestEmailLink(mode, email, lang);
        setSent(true);
        return;
      }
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

  const link = (label: MessageKey, to: Mode) => (
    <Pressable style={styles.switch} onPress={() => go(to)} accessibilityRole="button">
      <Text style={styles.link}>{t(label)}</Text>
    </Pressable>
  );

  if (byEmail && sent) {
    return (
      <View style={styles.screen}>
        <Text style={styles.title}>{t("checkEmailTitle")}</Text>
        <Text accessibilityLiveRegion="polite">
          {t(mode === "sign-up" ? "checkEmailSignUp" : "checkEmailReset", { email: email.trim() })}
        </Text>
        <Text style={styles.hint}>{t("checkEmailThenApp")}</Text>
        <Pressable style={styles.button} onPress={() => go("sign-in")} accessibilityRole="button">
          <Text style={styles.buttonText}>{t("backToSignIn")}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <Text style={styles.title}>{t(TITLE[mode])}</Text>
      {byEmail && (
        <Text style={styles.hint}>{t(mode === "sign-up" ? "signUpHint" : "forgotHint")}</Text>
      )}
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
      {!byEmail && (
        <TextInput
          style={styles.input}
          value={password}
          onChangeText={setPassword}
          placeholder={t(invited ? "newPassword" : "password")}
          secureTextEntry
          autoComplete={invited ? "new-password" : "password"}
          onSubmitEditing={() => void submit()}
        />
      )}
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
        <Text style={styles.buttonText}>
          {t(byEmail ? "sendLink" : invited ? "createAccount" : "signIn")}
        </Text>
      </Pressable>
      {mode === "sign-in" && (
        <Pressable
          style={[styles.google, busy && styles.busy]}
          onPress={() => void google()}
          disabled={busy}
          accessibilityRole="button"
        >
          <Text style={styles.googleText}>{t("signInWithGoogle")}</Text>
        </Pressable>
      )}
      {mode === "sign-in" ? (
        <>
          {options?.passwordReset && link("forgotPassword", "reset")}
          {options?.signUp && link("createAccount", "sign-up")}
          {link("haveInvitation", "invited")}
        </>
      ) : (
        link(byEmail ? "backToSignIn" : "haveAccount", "sign-in")
      )}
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
