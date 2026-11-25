/** The notes (P14): pinned notes as cards, the rest as a list, and the folders as chips. */
import { router } from "expo-router";
import { ScrollView, StyleSheet, View } from "react-native";
import { Text } from "../../src/ui/text";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NoteCard, NoteRow } from "../../src/components/note-row";
import { useStoreQuery, useT } from "../../src/store/provider";
import { useUiState } from "../../src/ui-state";
import { Card, Chip, Divider, GlassButton, Screen, SectionLabel, Title } from "../../src/ui/kit";
import { BAR_SPACE } from "../../src/ui/tab-bar";
import { usePalette } from "../../src/ui/theme";

export default function NotesScreen() {
  const { t } = useT();
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { place, setPlace } = useUiState();
  const notes = useStoreQuery((s) => s.listNotes(place));
  const roots = useStoreQuery((s) => s.folderTree());
  const folderName = useStoreQuery((s) =>
    place.kind === "folder" && place.id !== null ? s.getFolder(place.id)?.name : undefined,
  );
  const title =
    place.kind === "tag"
      ? `# ${place.tag}`
      : (folderName ?? (place.kind === "all" ? t("tabNotes") : t("topLevel")));
  const pinned = notes.filter((n) => n.pinned);
  const rest = notes.filter((n) => !n.pinned);

  const pairs: (typeof pinned)[] = [];
  for (let i = 0; i < pinned.length; i += 2) pairs.push(pinned.slice(i, i + 2));

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 14,
          paddingBottom: BAR_SPACE + 20,
          gap: 12,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.header, { paddingHorizontal: 20 }]}>
          <Title>{title}</Title>
          <GlassButton icon="folder" label={t("folders")} onPress={() => router.push("/folders")} />
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chips}
        >
          <Chip
            label={t("allNotes")}
            selected={place.kind === "all"}
            onPress={() => setPlace({ kind: "all" })}
          />
          {roots.map((f) => (
            <Chip
              key={f.id}
              label={f.name}
              selected={place.kind === "folder" && place.id === f.id}
              onPress={() => setPlace({ kind: "folder", id: f.id })}
            />
          ))}
        </ScrollView>

        <View style={{ paddingHorizontal: 20, gap: 10 }}>
          {pairs.length > 0 && <SectionLabel>{t("pinned")}</SectionLabel>}
          {pairs.map((pair) => (
            <View key={pair[0]!.id} style={{ flexDirection: "row", gap: 10 }}>
              {pair.map((n) => (
                <NoteCard key={n.id} note={n} />
              ))}
              {pair.length === 1 && <View style={{ flex: 1 }} />}
            </View>
          ))}

          {rest.length > 0 && (
            <SectionLabel>{pairs.length > 0 ? t("recent") : t("allNotes")}</SectionLabel>
          )}
          {rest.length > 0 && (
            <Card>
              {rest.map((n, i) => (
                <View key={n.id}>
                  {i > 0 && <Divider inset={16} />}
                  <NoteRow note={n} />
                </View>
              ))}
            </Card>
          )}

          {notes.length === 0 && (
            <Text
              style={{ textAlign: "center", color: p.textMuted, marginTop: 36, lineHeight: 21 }}
            >
              {t("noNotes")}
            </Text>
          )}
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  chips: { paddingHorizontal: 20, gap: 6 },
});
