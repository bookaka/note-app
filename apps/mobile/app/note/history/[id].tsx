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
import { useStore, useT } from "../../../src/store/provider";
import { parseServerTime } from "../../../src/sync/api";
import { useSession } from "../../../src/sync/provider";
import {
  bodyText,
  diffLines,
  hasChanges,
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
  const store = useStore();
  const client = useMemo(() => new VersionsClient(api), [api]);
  const [items, setItems] = useState<NoteVersion[] | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [open, setOpen] = useState<{
    version: NoteVersion;
    state: Uint8Array;
    text: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [full, setFull] = useState(false);
  // the note as it is now, to show what a version would change
  const current = useMemo(() => bodyText(store.loadBody(id)), [store, id]);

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
        <DiffView current={current} version={open.text} full={full} onSelect={setFull} />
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

function DiffView({
  current,
  version,
  full,
  onSelect,
}: {
  current: string;
  version: string;
  full: boolean;
  onSelect: (full: boolean) => void;
}) {
  const p = usePalette();
  const { t } = useT();
  const styles = useStyles();
  const lines = useMemo(() => diffLines(current, version), [current, version]);
  const changed = hasChanges(lines);
  const showDiff = changed && !full;
  return (
    <View style={styles.preview}>
      {changed && (
        <View style={styles.modes}>
          <Pressable
            onPress={() => onSelect(false)}
            accessibilityRole="button"
            accessibilityState={{ selected: !full }}
            style={[styles.mode, !full && { backgroundColor: p.accent }]}
          >
            <Text style={[styles.modeText, !full && { color: p.onAccent }]}>
              {t("versionChanges")}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => onSelect(true)}
            accessibilityRole="button"
            accessibilityState={{ selected: full }}
            style={[styles.mode, full && { backgroundColor: p.accent }]}
          >
            <Text style={[styles.modeText, full && { color: p.onAccent }]}>
              {t("versionFullText")}
            </Text>
          </Pressable>
        </View>
      )}
      <ScrollView contentContainerStyle={styles.previewInner}>
        {!changed && <Text style={{ color: p.textMuted }}>{t("versionNoChanges")}</Text>}
        {showDiff ? (
          <>
            <Text style={{ color: p.textMuted, fontSize: 12, marginBottom: 8 }}>
              {t("versionDiffHint")}
            </Text>
            {lines.map((l, i) => (
              <Text
                key={i}
                selectable
                style={[
                  styles.line,
                  l.kind === "add" && { backgroundColor: p.success + "33" },
                  l.kind === "del" && {
                    backgroundColor: p.danger + "26",
                    textDecorationLine: "line-through",
                  },
                  l.kind === "same" && { opacity: 0.6 },
                ]}
              >
                {(l.kind === "add" ? "+ " : l.kind === "del" ? "− " : "  ") + (l.text || " ")}
              </Text>
            ))}
          </>
        ) : (
          <Text selectable>{version || t("emptyNote")}</Text>
        )}
      </ScrollView>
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
    modes: { flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingTop: 8 },
    mode: { paddingVertical: 6, paddingHorizontal: 14, borderRadius: 16 },
    modeText: { fontSize: 13, fontWeight: "600" },
    line: { fontSize: 14.5, lineHeight: 21, paddingHorizontal: 4, borderRadius: 4 },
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
