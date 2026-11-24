/** The note list of the current place (all notes, a folder, a tag), with search, ＋ and voice commands. */
import { router, useNavigation } from "expo-router";
import { useLayoutEffect } from "react";
import { Alert, FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { NoteRow } from "../../src/components/note-row";
import { SearchBar } from "../../src/components/search-bar";
import { errorKey } from "../../src/errors";
import { useStore, useStoreQuery, useT } from "../../src/store/provider";
import { useUiState } from "../../src/ui-state";
import { parseVoiceCommand } from "../../src/voice/commands";
import { useVoice } from "../../src/voice/use-voice";

export default function NotesScreen() {
  const { t } = useT();
  const store = useStore();
  const navigation = useNavigation();
  const { place, query, setQuery } = useUiState();
  const voice = useVoice();
  const scopeOnly = useUiState((s) => s.scopeOnly);
  const folderName = useStoreQuery((s) =>
    place.kind === "folder" && place.id !== null ? s.getFolder(place.id)?.name : undefined,
  );
  const title =
    place.kind === "tag"
      ? `# ${place.tag}`
      : (folderName ?? (place.kind === "all" ? t("allNotes") : t("topLevel")));
  useLayoutEffect(() => navigation.setOptions({ title }), [navigation, title]);

  const searching = query.trim() !== "";
  // P11: notes opened lately on this device, above the list of all notes.
  const recent = useStoreQuery((s) =>
    place.kind === "all" && query.trim() === "" ? s.recentNotes(8) : [],
  );
  const notes = useStoreQuery((s) =>
    searching
      ? s.search(query, scopeOnly && place.kind !== "all" ? place : undefined).map((h) => h.note)
      : s.listNotes(place),
  );

  // A note made while a tag is shown carries that tag, so it shows up in the list.
  const create = () => {
    try {
      const note = store.createNote({
        folderId: place.kind === "folder" ? place.id : null,
        tags: place.kind === "tag" ? [place.tag] : [],
      });
      router.push(`/note/${note.id}?new=1`);
    } catch (e) {
      Alert.alert(t(errorKey(e)));
    }
  };

  // P7 (R6.AC2): "new note …", "find …", "read note …" in Vietnamese or English.
  const command = () =>
    voice.listen((spoken) => {
      const c = parseVoiceCommand(spoken);
      if (!c) {
        Alert.alert(t("voiceUnknownCommand"));
        return;
      }
      if (c.kind === "find") {
        setQuery(c.query);
        return;
      }
      if (c.kind === "read") {
        const hit = store.search(c.query)[0];
        if (!hit) Alert.alert(t("voiceNoNote", { query: c.query }));
        else router.push(`/note/${hit.note.id}?read=1`);
        return;
      }
      try {
        const note = store.createNote({
          title: c.title,
          folderId: place.kind === "folder" ? place.id : null,
          tags: place.kind === "tag" ? [place.tag] : [],
        });
        router.push(`/note/${note.id}`);
      } catch (e) {
        Alert.alert(t(errorKey(e)));
      }
    });

  return (
    <View style={styles.screen}>
      <SearchBar />
      {voice.listening && (
        <Text style={styles.listening} accessibilityLiveRegion="polite">
          {voice.heard || t("listening")}
        </Text>
      )}
      <FlatList
        data={notes}
        keyExtractor={(n) => n.id}
        renderItem={({ item }) => <NoteRow note={item} />}
        ListHeaderComponent={
          recent.length > 0 ? (
            <View>
              <Text style={styles.section}>{t("recent")}</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.recent}
              >
                {recent.map((n) => (
                  <Pressable
                    key={n.id}
                    style={styles.chip}
                    onPress={() => router.push(`/note/${n.id}`)}
                    accessibilityRole="button"
                  >
                    <Text numberOfLines={1} style={styles.chipText}>
                      {n.locked ? "🔒 " : ""}
                      {n.title.trim() ||
                        n.snippet.split("\n").find((l) => l.trim() !== "") ||
                        t("emptyNote")}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          <Text style={styles.empty}>{searching ? t("noResults") : t("noNotes")}</Text>
        }
        keyboardShouldPersistTaps="handled"
      />
      <Pressable
        style={[styles.fab, styles.voiceFab, voice.listening && styles.live]}
        onPress={() => (voice.listening ? voice.stop() : command())}
        accessibilityLabel={t("voiceCommand")}
        accessibilityState={{ busy: voice.listening }}
      >
        <Text style={styles.fabText}>🎤</Text>
      </Pressable>
      <Pressable
        style={styles.fab}
        onPress={create}
        onLongPress={() => router.push("/templates")}
        accessibilityLabel={t("newNote")}
        accessibilityHint={t("newNoteHint")}
        accessibilityActions={[{ name: "longpress", label: t("fromTemplate") }]}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === "longpress") router.push("/templates");
        }}
      >
        <Text style={styles.fabText}>＋</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  empty: { textAlign: "center", marginTop: 48, opacity: 0.6, paddingHorizontal: 24 },
  fab: {
    position: "absolute",
    right: 20,
    bottom: 28,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: "#3b6cff",
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
  },
  fabText: { color: "white", fontSize: 28, lineHeight: 32 },
  voiceFab: { bottom: 96, backgroundColor: "#5c6bc0" },
  live: { backgroundColor: "#c62828" },
  section: { paddingHorizontal: 16, paddingTop: 8, fontSize: 13, opacity: 0.6 },
  recent: { paddingHorizontal: 12, paddingVertical: 8, gap: 8 },
  chip: {
    maxWidth: 180,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: "rgba(127,127,127,0.15)",
  },
  chipText: { fontSize: 14 },
  listening: { paddingHorizontal: 16, paddingVertical: 6, fontStyle: "italic", opacity: 0.8 },
});
