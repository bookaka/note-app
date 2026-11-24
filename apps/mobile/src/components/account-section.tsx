/** The account part of Settings: sign in, change password, sign out (here or everywhere), upload
 * notes made before sign-in. Sign-out with unsent changes warns first. */
import { router } from "expo-router";
import { useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { errorKey } from "../errors";
import { useStore, useStoreQuery, useT } from "../store/provider";
import { useSession } from "../sync/provider";
import { GoogleLinkDialog } from "./google-link-dialog";
import { GuestUploadDialog, hasGuestRows } from "./guest-upload-dialog";
import { PasswordDialog } from "./password-dialog";

export function AccountSection() {
  const { t } = useT();
  const store = useStore();
  const { session, state, email, syncNow } = useSession();
  const guestRows = useStoreQuery((s) => hasGuestRows(s.spaceCounts("guest")));
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [googleOpen, setGoogleOpen] = useState(false);

  const failed = (e: unknown) => Alert.alert(t(errorKey(e)));
  const signOut = () => {
    const unsent = store.unsentCount();
    const go = () => void session.signOut().catch(failed);
    if (unsent === 0) {
      go();
      return;
    }
    Alert.alert(t("unsentChanges", { count: unsent }), undefined, [
      { text: t("cancel"), style: "cancel" },
      { text: t("syncFirst"), onPress: () => void syncNow().catch(failed) },
      { text: t("signOutAnyway"), style: "destructive", onPress: go },
    ]);
  };
  const signOutEverywhere = () =>
    Alert.alert(t("signOutEverywhere"), t("confirmSignOutEverywhere"), [
      { text: t("cancel"), style: "cancel" },
      {
        text: t("signOutEverywhere"),
        style: "destructive",
        onPress: () => void session.signOutEverywhere().catch(failed),
      },
    ]);

  return (
    <View>
      <Text style={styles.header}>{t("account")}</Text>
      {state === "signed_out" && (
        <Row label={t("signIn")} onPress={() => router.push("/sign-in")} />
      )}
      {state !== "signed_out" && email !== null && (
        <Text style={styles.line}>{t("signedInAs", { email })}</Text>
      )}
      {state === "ended" && (
        <>
          <Text style={[styles.line, styles.warning]}>{t("sessionEnded")}</Text>
          <Row label={t("signInAgain")} onPress={() => router.push("/sign-in")} />
        </>
      )}
      {state === "signed_in" && (
        <>
          <Row label={t("changePassword")} onPress={() => setPasswordOpen(true)} />
          <Row label={t("linkGoogle")} onPress={() => setGoogleOpen(true)} />
          {guestRows && <Row label={t("uploadGuestLater")} onPress={() => setUploadOpen(true)} />}
          <Row label={t("signOutEverywhere")} onPress={signOutEverywhere} />
        </>
      )}
      {state !== "signed_out" && <Row label={t("signOut")} onPress={signOut} />}
      <PasswordDialog visible={passwordOpen} onClose={() => setPasswordOpen(false)} />
      <GuestUploadDialog visible={uploadOpen} onClose={() => setUploadOpen(false)} />
      <GoogleLinkDialog visible={googleOpen} onClose={() => setGoogleOpen(false)} />
    </View>
  );
}

function Row(p: { label: string; onPress: () => void }) {
  return (
    <Pressable style={styles.row} onPress={p.onPress} accessibilityRole="button">
      <Text>{p.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: {
    fontSize: 12,
    fontWeight: "600",
    opacity: 0.6,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  line: { paddingHorizontal: 16, paddingVertical: 8 },
  warning: { color: "#b26a00" },
  row: { paddingHorizontal: 16, paddingVertical: 12 },
});
