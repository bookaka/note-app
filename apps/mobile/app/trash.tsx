/** The trash: binned notes and folder branches, days left, restore and delete forever. */
import { type Palette, usePalette } from "../src/ui/theme";
import { useMemo } from "react";
import { Alert, FlatList, Pressable, StyleSheet, View } from "react-native";
import { Text } from "../src/ui/text";
import type { TrashItem } from "../src/store";
import { useStore, useStoreQuery, useT } from "../src/store/provider";

export default function TrashScreen() {
  const styles = useStyles();
  const { t } = useT();
  const store = useStore();
  const items = useStoreQuery((s) => s.listTrash());
  const restore = (item: TrashItem) => {
    if (item.kind === "folder") {
      store.restoreFolder(item.id);
    } else if (store.restoreNote(item.id).movedToTop) {
      Alert.alert(t("movedToTop"));
    }
  };
  const purge = (item: TrashItem) =>
    Alert.alert(t("deleteForever"), t("confirmDeleteForever"), [
      { text: t("cancel"), style: "cancel" },
      {
        text: t("deleteForever"),
        style: "destructive",
        onPress: () =>
          item.kind === "folder" ? store.purgeFolder(item.id) : store.purgeNote(item.id),
      },
    ]);
  const emptyAll = () =>
    Alert.alert(t("emptyTrash"), t("confirmEmptyTrash", { count: items.length }), [
      { text: t("cancel"), style: "cancel" },
      {
        text: t("emptyTrash"),
        style: "destructive",
        onPress: () => {
          for (const item of items) {
            try {
              // a folder's purge can already have taken a note listed after it
              if (item.kind === "folder") store.purgeFolder(item.id);
              else store.purgeNote(item.id);
            } catch {
              /* already gone */
            }
          }
        },
      },
    ]);
  return (
    <FlatList
      data={items}
      ListHeaderComponent={
        items.length > 0 ? (
          <Pressable
            style={styles.emptyAll}
            onPress={emptyAll}
            accessibilityRole="button"
            accessibilityLabel={t("emptyTrash")}
          >
            <Text style={styles.purge}>{t("emptyTrash")}</Text>
          </Pressable>
        ) : undefined
      }
      keyExtractor={(i) => i.id}
      ListEmptyComponent={<Text style={styles.empty}>{t("trashEmpty")}</Text>}
      renderItem={({ item }) => (
        <View style={styles.row}>
          <View style={styles.main}>
            <Text numberOfLines={1} style={styles.label}>
              {item.kind === "folder" ? "📁 " : ""}
              {item.label.trim() || t("untitled")}
            </Text>
            <Text style={styles.detail}>
              {t("daysLeft", { count: item.daysLeft })}
              {item.kind === "folder" ? ` · ${t("noteCount", { count: item.noteCount })}` : ""}
            </Text>
          </View>
          <Pressable style={styles.button} onPress={() => restore(item)}>
            <Text style={styles.restore}>{t("restore")}</Text>
          </Pressable>
          <Pressable
            style={styles.button}
            onPress={() => purge(item)}
            accessibilityLabel={t("deleteForever")}
          >
            <Text style={styles.purge}>{t("deleteForever")}</Text>
          </Pressable>
        </View>
      )}
    />
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    empty: { textAlign: "center", marginTop: 48, opacity: 0.6 },
    row: {
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: "rgba(127,127,127,0.3)",
    },
    main: { flex: 1 },
    label: { fontSize: 16 },
    detail: { fontSize: 13, opacity: 0.6, marginTop: 2 },
    button: { paddingHorizontal: 10, paddingVertical: 6 },
    restore: { color: p.accent, fontWeight: "600" },
    purge: { color: p.danger, fontWeight: "600" },
    emptyAll: {
      alignSelf: "flex-end",
      paddingHorizontal: 16,
      paddingVertical: 12,
      minHeight: 44,
      justifyContent: "center",
    },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
