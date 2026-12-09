/**
 * The account part of Settings (P14): sign in, change password, link Google, upload notes made
 * before sign-in, sign out (here or everywhere). Sign-out with unsent changes warns first.
 */
import { router } from "expo-router";
import { useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { Text } from "../ui/text";
import { clearConversations } from "../sync/chat-history-store";
import { errorKey } from "../errors";
import { useStore, useStoreQuery, useT } from "../store/provider";
import { useSession } from "../sync/provider";
import { Card, Divider } from "../ui/kit";
import { usePalette } from "../ui/theme";
import { GoogleLinkDialog } from "./google-link-dialog";
import { GuestUploadDialog, hasGuestRows } from "./guest-upload-dialog";
import { DeleteAccountDialog } from "./delete-account-dialog";
import { PasswordDialog } from "./password-dialog";

export function AccountSection() {
  const { t } = useT();
  const p = usePalette();
  const store = useStore();
  const { session, state, syncNow } = useSession();
  const guestRows = useStoreQuery((s) => hasGuestRows(s.spaceCounts("guest")));
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [googleOpen, setGoogleOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const failed = (e: unknown) => Alert.alert(t(errorKey(e)));
  const signOut = () => {
    const unsent = store.unsentCount();
    const go = () => void session.signOut().then(clearConversations).catch(failed);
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
        onPress: () => void session.signOutEverywhere().then(clearConversations).catch(failed),
      },
    ]);

  const rows: { label: string; onPress: () => void; tone?: "danger" | "accent" }[] = [];
  if (state === "signed_out")
    rows.push({ label: t("signIn"), onPress: () => router.push("/sign-in"), tone: "accent" });
  if (state === "ended")
    rows.push({ label: t("signInAgain"), onPress: () => router.push("/sign-in"), tone: "accent" });
  if (state === "signed_in") {
    rows.push({ label: t("changePassword"), onPress: () => setPasswordOpen(true) });
    rows.push({ label: t("linkGoogle"), onPress: () => setGoogleOpen(true) });
    if (guestRows) rows.push({ label: t("uploadGuestLater"), onPress: () => setUploadOpen(true) });
    rows.push({ label: t("signOutEverywhere"), onPress: signOutEverywhere });
    rows.push({ label: t("deleteAccount"), onPress: () => setDeleteOpen(true), tone: "danger" });
  }
  if (state !== "signed_out") rows.push({ label: t("signOut"), onPress: signOut, tone: "danger" });

  return (
    <View style={{ gap: 8 }}>
      {state === "ended" && (
        <Text style={{ color: p.warn, paddingHorizontal: 4 }}>{t("sessionEnded")}</Text>
      )}
      <Card>
        {rows.map((r, i) => (
          <View key={r.label}>
            {i > 0 && <Divider inset={14} />}
            <Pressable
              onPress={r.onPress}
              accessibilityRole="button"
              style={{ paddingHorizontal: 14, paddingVertical: 13 }}
            >
              <Text
                style={{
                  fontSize: 15,
                  color: r.tone === "danger" ? p.danger : r.tone === "accent" ? p.accent : p.text,
                  fontWeight: r.tone ? "600" : "400",
                }}
              >
                {r.label}
              </Text>
            </Pressable>
          </View>
        ))}
      </Card>
      <PasswordDialog visible={passwordOpen} onClose={() => setPasswordOpen(false)} />
      <GuestUploadDialog visible={uploadOpen} onClose={() => setUploadOpen(false)} />
      <GoogleLinkDialog visible={googleOpen} onClose={() => setGoogleOpen(false)} />
      <DeleteAccountDialog visible={deleteOpen} onClose={() => setDeleteOpen(false)} />
    </View>
  );
}
