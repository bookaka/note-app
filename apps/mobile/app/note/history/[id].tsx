/**
 * Version history of a note (P10): the versions saved when editing sessions ended, newest first,
 * with who edited and a preview. Opening one shows its text; restoring it replaces the note's text
 * in the open editor as a new edit (nothing is lost: the version before can be restored again).
 */
import { type Palette, usePalette } from "../../../src/ui/theme";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { Text } from "../../../src/ui/text";
import { LockGate } from "../../../src/components/lock-gate";
import { errorKey } from "../../../src/errors";
import type { MessageKey } from "../../../src/i18n";
import { useT } from "../../../src/store/provider";
import { parseServerTime } from "../../../src/sync/api";
import { useSession } from "../../../src/sync/provider";
import {
  requestRestore,
  VersionsClient,
  versionText,
  type NoteVersion,
} from "../../../src/versions";

export default function HistoryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <LockGate noteId={id}>
      <History />
    </LockGate>
  );
}

function History() {
  const styles = useStyles();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, date, lang } = useT();
  const { api } = useSession();
  const client = useMemo(() => new VersionsClient(api), [api]);
  const [items, setItems] = useState<NoteVersion[] | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [open, setOpen] = useState<{
    version: NoteVersion;
    state: Uint8Array;
    text: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    client.list(id).then(setItems, (e: unknown) => setError(errorKey(e)));
  }, [client, id]);

  const time = (iso: string) => {
    const ms = parseServerTime(iso);
    const clock = new Date(ms).toLocaleTimeString(lang === "vi" ? "vi-VN" : "en-GB", {
      hour: "2-digit",
      minute: "2-digit",
    });
    return `${date(ms)} ${clock}`;
  };

  const show = (v: NoteVersion) => {
    setBusy(true);
    client
      .state(id, v.id)
      .then(
        (state) => setOpen({ version: v, state, text: versionText(state) }),
        (e: unknown) => Alert.alert(t(errorKey(e))),
      )
      .finally(() => setBusy(false));
  };

  const restore = () => {
    if (!open) return;
    Alert.alert(t("restoreVersionConfirm", { time: time(open.version.ended_at) }), undefined, [
      { text: t("cancel"), style: "cancel" },
      {
        text: t("restoreVersion"),
        onPress: () => {
          if (requestRestore(id, open.state)) router.back();
          else Alert.alert(t("somethingWentWrong"));
        },
      },
    ]);
  };

  if (open) {
    return (
      <View style={styles.screen}>
        <Stack.Screen options={{ title: time(open.version.ended_at) }} />
        <ScrollView style={styles.preview} contentContainerStyle={styles.previewInner}>
          <Text selectable>{open.text || t("emptyNote")}</Text>
        </ScrollView>
        <View style={styles.actions}>
          <Pressable
            style={styles.secondary}
            onPress={() => setOpen(null)}
            accessibilityRole="button"
          >
            <Text>{t("cancel")}</Text>
          </Pressable>
          <Pressable style={styles.button} onPress={restore} accessibilityRole="button">
            <Text style={styles.buttonText}>{t("restoreVersion")}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: t("versionHistory") }} />
      {error !== null && <Text style={styles.error}>{t(error)}</Text>}
      {items === null && error === null && <ActivityIndicator style={styles.loading} />}
      {busy && <ActivityIndicator />}
      <FlatList
        data={items ?? []}
        keyExtractor={(v) => String(v.id)}
        ListEmptyComponent={
          items === null ? undefined : <Text style={styles.empty}>{t("noVersions")}</Text>
        }
        renderItem={({ item }) => (
          <Pressable style={styles.row} onPress={() => show(item)} accessibilityRole="button">
            <Text style={styles.when}>{time(item.ended_at)}</Text>
            {item.authors.length > 0 && (
              <Text style={styles.meta}>{item.authors.map((a) => a.email).join(", ")}</Text>
            )}
            <Text numberOfLines={2} style={styles.snippet}>
              {item.preview || t("emptyNote")}
            </Text>
          </Pressable>
        )}
      />
    </View>
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    screen: { flex: 1 },
    loading: { marginTop: 24 },
    error: { color: p.danger, padding: 16 },
    empty: { padding: 24, opacity: 0.6, textAlign: "center" },
    row: { paddingHorizontal: 16, paddingVertical: 12, gap: 2 },
    when: { fontWeight: "600" },
    meta: { fontSize: 12, opacity: 0.6 },
    snippet: { opacity: 0.8 },
    preview: { flex: 1 },
    previewInner: { padding: 16 },
    actions: { flexDirection: "row", justifyContent: "flex-end", gap: 12, padding: 16 },
    secondary: { paddingVertical: 12, paddingHorizontal: 16 },
    button: {
      backgroundColor: p.accent,
      borderRadius: 8,
      paddingVertical: 12,
      paddingHorizontal: 16,
    },
    buttonText: { color: p.onAccent, fontWeight: "600" },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
