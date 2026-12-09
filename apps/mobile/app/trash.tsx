/** The trash: binned notes and folder branches, days left, restore and delete forever. */
import { Alert, FlatList, View } from "react-native";
import { Text } from "../src/ui/text";
import type { TrashItem } from "../src/store";
import { useStore, useStoreQuery, useT } from "../src/store/provider";
import { Button, Card, EmptyState, Screen } from "../src/ui/kit";
import { usePalette } from "../src/ui/theme";

export default function TrashScreen() {
  const p = usePalette();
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
    <Screen>
      <FlatList
        data={items}
        contentContainerStyle={{ padding: 16, paddingTop: 8, gap: 12, flexGrow: 1 }}
        ListHeaderComponent={
          items.length > 0 ? (
            <View style={{ alignItems: "flex-end" }}>
              <Button compact variant="danger" label={t("emptyTrash")} onPress={emptyAll} />
            </View>
          ) : undefined
        }
        keyExtractor={(i) => i.id}
        ListEmptyComponent={<EmptyState icon="trash-2" title={t("trashEmpty")} />}
        renderItem={({ item }) => (
          <Card style={{ padding: 14, gap: 12 }}>
            <View style={{ gap: 2 }}>
              <Text numberOfLines={1} style={{ fontSize: 16, fontWeight: "600", color: p.text }}>
                {item.kind === "folder" ? "📁 " : ""}
                {item.label.trim() || t("untitled")}
              </Text>
              <Text style={{ fontSize: 13, color: p.textMuted }}>
                {t(item.daysLeft === 1 ? "daysLeftOne" : "daysLeft", { count: item.daysLeft })}
                {item.kind === "folder"
                  ? ` · ${t(item.noteCount === 1 ? "noteCountOne" : "noteCount", { count: item.noteCount })}`
                  : ""}
              </Text>
            </View>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Button
                compact
                variant="secondary"
                label={t("restore")}
                onPress={() => restore(item)}
              />
              <Button
                compact
                variant="danger"
                label={t("deleteForever")}
                onPress={() => purge(item)}
              />
            </View>
          </Card>
        )}
      />
    </Screen>
  );
}
