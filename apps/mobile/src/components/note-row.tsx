/** A note in a list (P14): title, a line of its text, tags and when it changed. */
import { router } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "../ui/text";
import type { NoteRow as Row } from "../store";
import { useT } from "../store/provider";
import { Icon } from "../ui/icon";
import { usePalette } from "../ui/theme";

export function noteTitle(note: Row, empty: string): string {
  const firstLine = note.snippet.split("\n").find((l) => l.trim() !== "") ?? "";
  return note.title.trim() || firstLine || empty;
}

export function NoteRow({ note }: { note: Row }) {
  const { t, date } = useT();
  const p = usePalette();
  const body = note.snippet
    .split("\n")
    .filter((l) => l.trim() !== "")
    .slice(note.title.trim() ? 0 : 1)
    .join(" · ");
  return (
    <Pressable
      style={styles.row}
      onPress={() => router.push(`/note/${note.id}`)}
      accessibilityRole="button"
    >
      <View style={styles.top}>
        <View style={styles.titleLine}>
          {note.pinned && <Icon name="bookmark" size={13} color={p.accent} />}
          {note.locked && <Icon name="lock" size={13} color={p.textMuted} />}
          <Text style={styles.title} numberOfLines={1}>
            {noteTitle(note, t("emptyNote"))}
          </Text>
        </View>
        <Text style={{ fontSize: 12, color: p.textFaint }}>{date(note.updatedAt)}</Text>
      </View>
      {body !== "" && (
        <Text style={{ fontSize: 13, color: p.textMuted, lineHeight: 19 }} numberOfLines={2}>
          {body}
        </Text>
      )}
      {note.tags.length > 0 && (
        <Text style={{ fontSize: 12, color: p.accent }} numberOfLines={1}>
          {note.tags.map((tag) => `#${tag}`).join("  ")}
        </Text>
      )}
    </Pressable>
  );
}

/** A pinned note as a card (two to a row). */
export function NoteCard({ note }: { note: Row }) {
  const { t, date } = useT();
  const p = usePalette();
  const body = note.snippet
    .split("\n")
    .filter((l) => l.trim() !== "")
    .slice(note.title.trim() ? 0 : 1)
    .join("\n");
  return (
    <Pressable
      onPress={() => router.push(`/note/${note.id}`)}
      accessibilityRole="button"
      style={[styles.card, { backgroundColor: p.surface, borderColor: p.hairline }]}
    >
      <Text style={{ fontSize: 15, fontWeight: "600", lineHeight: 20 }} numberOfLines={2}>
        {noteTitle(note, t("emptyNote"))}
      </Text>
      {body !== "" && (
        <Text style={{ fontSize: 13, color: p.textMuted, lineHeight: 18 }} numberOfLines={4}>
          {body}
        </Text>
      )}
      <Text style={{ fontSize: 12, color: p.textFaint, marginTop: "auto" }}>
        {date(note.updatedAt)}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { paddingHorizontal: 16, paddingVertical: 13, gap: 3 },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  titleLine: { flexDirection: "row", alignItems: "center", gap: 6, flex: 1 },
  title: { fontSize: 15, fontWeight: "600", flexShrink: 1 },
  card: {
    flex: 1,
    minHeight: 132,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 6,
  },
});
