/** The note list of the current place (all notes, a folder, a tag), with search and ＋. */
import { router, useNavigation } from "expo-router";
import { useLayoutEffect } from "react";
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { NoteRow } from "../../src/components/note-row";
import { SearchBar } from "../../src/components/search-bar";
import { errorKey } from "../../src/errors";
import { useStore, useStoreQuery, useT } from "../../src/store/provider";
import { useUiState } from "../../src/ui-state";

export default function NotesScreen() {
  const { t } = useT();
  const store = useStore();
  const navigation = useNavigation();
  const { place, query } = useUiState();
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

  return (
    <View style={styles.screen}>
      <SearchBar />
      <FlatList
        data={notes}
        keyExtractor={(n) => n.id}
        renderItem={({ item }) => <NoteRow note={item} />}
        ListEmptyComponent={
          <Text style={styles.empty}>{searching ? t("noResults") : t("noNotes")}</Text>
        }
        keyboardShouldPersistTaps="handled"
      />
      <Pressable style={styles.fab} onPress={create} accessibilityLabel={t("newNote")}>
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
});
