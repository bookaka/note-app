/**
 * Notes close in meaning to this one: the server's search (the local embedding service, nothing
 * leaves the machine) asked with this note's title and the start of its text. Needs a sign-in and
 * a synced note, like the rest of the search by meaning.
 */
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from "react-native";
import { LockGate } from "../../../src/components/lock-gate";
import { useStore, useT } from "../../../src/store/provider";
import { relatedHits, relatedQuestion } from "../../../src/sync/recall";
import { useSession } from "../../../src/sync/provider";
import { useRecall } from "../../../src/sync/use-recall";
import { Text } from "../../../src/ui/text";
import { type Palette, usePalette } from "../../../src/ui/theme";
import { bodyText } from "../../../src/versions";

export default function RelatedScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <LockGate noteId={id}>
      <Related />
    </LockGate>
  );
}

function Related() {
  const styles = useStyles();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useT();
  const store = useStore();
  const { state } = useSession();
  const note = store.getNote(id);
  const question = useMemo(
    () => (note ? relatedQuestion(note.title, bodyText(store.loadBody(id))) : ""),
    [note, store, id],
  );
  const { result, loading } = useRecall(question);
  const hits = relatedHits(result, id);

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: t("relatedNotes") }} />
      {state !== "signed_in" ? (
        <Text style={styles.empty}>{t("relatedNeedsSync")}</Text>
      ) : loading && hits.length === 0 ? (
        <ActivityIndicator style={styles.loading} />
      ) : hits.length === 0 ? (
        <Text style={styles.empty}>{t("relatedNone")}</Text>
      ) : (
        <FlatList
          data={hits}
          keyExtractor={(h) => h.note_id}
          renderItem={({ item }) => (
            <Pressable
              style={styles.row}
              onPress={() => router.push(`/note/${item.note_id}`)}
              accessibilityRole="button"
            >
              <Text style={styles.title}>{item.title || t("untitled")}</Text>
              {item.passages[0] && (
                <Text style={styles.snippet} numberOfLines={2}>
                  {item.passages[0].text}
                </Text>
              )}
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const makeStyles = (p: Palette) =>
  StyleSheet.create({
    screen: { flex: 1 },
    loading: { marginTop: 24 },
    empty: { padding: 24, color: p.textMuted, textAlign: "center" },
    row: { paddingHorizontal: 16, paddingVertical: 12, gap: 2 },
    title: { fontWeight: "600" },
    snippet: { color: p.textMuted },
  });

function useStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}
