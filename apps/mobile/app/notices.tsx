/** Notices from the server (for now: an edit that reached a deleted note was kept in a copy). */
import { router } from "expo-router";
import { Alert, FlatList, View } from "react-native";
import { Text } from "../src/ui/text";
import { errorKey } from "../src/errors";
import { useStore, useT } from "../src/store/provider";
import { parseServerTime } from "../src/sync/api";
import { noticeMessage } from "../src/sync/notices";
import { useNotices } from "../src/sync/provider";
import { Button, Card, EmptyState, Screen } from "../src/ui/kit";
import { usePalette } from "../src/ui/theme";

export default function NoticesScreen() {
  const p = usePalette();
  const { t, date } = useT();
  const store = useStore();
  const board = useNotices();
  const titleOf = (id: string) => store.getNote(id)?.title || undefined;
  return (
    <Screen>
      <FlatList
        data={board.items}
        keyExtractor={(n) => n.id}
        contentContainerStyle={{ padding: 16, paddingTop: 8, gap: 12, flexGrow: 1 }}
        ListEmptyComponent={
          <EmptyState icon="bell" title={t("noticesEmptyTitle")} hint={t("noNotices")} />
        }
        renderItem={({ item }) => {
          const m = noticeMessage(item, titleOf);
          const openable = m.openNoteId !== null && store.getNote(m.openNoteId) !== undefined;
          return (
            <Card style={{ padding: 14, gap: 10 }}>
              <Text style={{ fontSize: 12, color: p.textMuted }}>
                {date(parseServerTime(item.created_at))}
              </Text>
              <Text style={{ fontSize: 15, lineHeight: 21, color: p.text }}>
                {t(m.key, m.params)}
              </Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                {openable && (
                  <Button
                    compact
                    label={t("openNote")}
                    onPress={() => router.push(m.openPath ?? `/note/${m.openNoteId}`)}
                  />
                )}
                <Button
                  compact
                  variant="secondary"
                  label={t("dismiss")}
                  onPress={() =>
                    void board.dismiss(item.id).catch((e: unknown) => Alert.alert(t(errorKey(e))))
                  }
                />
              </View>
            </Card>
          );
        }}
      />
    </Screen>
  );
}
