/** Notices from the server (for now: an edit that reached a deleted note was kept in a copy). */
import { type Palette, usePalette } from "../src/ui/theme";
import { useMemo } from "react";
import { router } from "expo-router";
import { Alert, FlatList, Pressable, StyleSheet, View } from "react-native";
import { Text } from "../src/ui/text";
import { errorKey } from "../src/errors";
import { useStore, useT } from "../src/store/provider";
import { parseServerTime } from "../src/sync/api";
import { noticeMessage } from "../src/sync/notices";
import { useNotices } from "../src/sync/provider";

export default function NoticesScreen() {
  const styles = useStyles();
  const { t, date } = useT();
  const store = useStore();
  const board = useNotices();
  const titleOf = (id: string) => store.getNote(id)?.title || undefined;
  return (
    <FlatList
      data={board.items}
      keyExtractor={(n) => n.id}
      ListEmptyComponent={<Text style={styles.empty}>{t("noNotices")}</Text>}
      renderItem={({ item }) => {
        const m = noticeMessage(item, titleOf);
        const openable = m.openNoteId !== null && store.getNote(m.openNoteId) !== undefined;
        return (
          <View style={styles.row}>
            <Text style={styles.when}>{date(parseServerTime(item.created_at))}</Text>
            <Text>{t(m.key, m.params)}</Text>
            <View style={styles.buttons}>
              {openable && (
                <Pressable
                  style={styles.button}
                  onPress={() => router.push(m.openPath ?? `/note/${m.openNoteId}`)}
                >
                  <Text style={styles.primary}>{t("openNote")}</Text>
                </Pressable>
              )}
              <Pressable
                style={styles.button}
                onPress={() =>
                  void board.dismiss(item.id).catch((e: unknown) => Alert.alert(t(errorKey(e))))
                }
              >
                <Text>{t("dismiss")}</Text>
              </Pressable>
            </View>
          </View>
        );
      }}
    />
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    empty: { padding: 24, opacity: 0.6, textAlign: "center" },
    row: { paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
    when: { fontSize: 12, opacity: 0.6 },
    buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
    button: { paddingHorizontal: 12, paddingVertical: 6 },
    primary: { fontWeight: "600", color: p.accent },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
