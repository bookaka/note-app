/** One note in a list: title (or the body's first line), tags and the date of the last change. */
import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { NoteRow as Row } from "../store";
import { useT } from "../store/provider";

export function NoteRow({ note }: { note: Row }) {
  const { t, date } = useT();
  const firstLine = note.snippet.split("\n").find((l) => l.trim() !== "") ?? "";
  const title = note.title.trim() || firstLine || t("emptyNote");
  return (
    <Pressable style={styles.row} onPress={() => router.push(`/note/${note.id}`)}>
      <View style={styles.main}>
        <Text style={styles.title} numberOfLines={1}>
          {note.pinned ? "📌 " : ""}
          {note.locked ? "🔒 " : ""}
          {title}
        </Text>
        {note.tags.length > 0 && (
          <Text style={styles.tags} numberOfLines={1}>
            {note.tags.map((tag) => `#${tag}`).join("  ")}
          </Text>
        )}
      </View>
      <Text style={styles.date}>{date(note.updatedAt)}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "rgba(127,127,127,0.3)",
  },
  main: { flex: 1, marginRight: 8 },
  title: { fontSize: 16 },
  tags: { fontSize: 13, opacity: 0.6, marginTop: 2 },
  date: { fontSize: 13, opacity: 0.6 },
});
