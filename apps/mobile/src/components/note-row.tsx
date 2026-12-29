/** A note in a list (P14): title, a line of its text, tags and when it changed. */
import { router } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "../ui/text";
import type { NoteRow as Row } from "../store";
import { useStoreQuery, useT } from "../store/provider";
import { Icon } from "../ui/icon";
import { pressable } from "../ui/motion";
import { tintOf } from "../ui/style-colors";
import { usePalette } from "../ui/theme";
import { tagSummary } from "../tag-summary";

export function noteTitle(note: Row, empty: string): string {
  const firstLine = note.snippet.split("\n").find((l) => l.trim() !== "") ?? "";
  return note.title.trim() || firstLine || empty;
}

/**
 * Choosing several notes in a list: a long press starts, a press then ticks instead of opening.
 * The long press handler stays in place while choosing (a long press then ticks too): the long press
 * itself starts the choosing, and a row that drops its handler at that moment (it is drawn again with
 * the finger still down) makes React Native count the release as a press, which would untick it.
 */
export interface Pick {
  active: boolean;
  picked: boolean;
  toggle: () => void;
}

/** `created`: the row shows when the note was made, not when it last changed. */
export function NoteRow({ note, pick, created }: { note: Row; pick?: Pick; created?: boolean }) {
  const { t, date } = useT();
  const p = usePalette();
  const style = useStoreQuery((s) => s.listStyles()[note.id]);
  const tint = tintOf(style?.color ?? "");
  const body = note.snippet
    .split("\n")
    .filter((l) => l.trim() !== "")
    .slice(note.title.trim() ? 0 : 1)
    .join(" · ");
  return (
    <Pressable
      style={pressable([styles.row, pick?.picked && { backgroundColor: p.fill }])}
      onPress={() => (pick?.active ? pick.toggle() : router.push(`/note/${note.id}`))}
      onLongPress={pick ? () => pick.toggle() : undefined}
      accessibilityRole={pick?.active ? "checkbox" : "button"}
      accessibilityState={pick?.active ? { checked: pick.picked } : undefined}
      accessibilityHint={pick && !pick.active ? t("selectNote") : undefined}
    >
      {pick?.active && (
        <View
          style={[
            styles.pickBox,
            pick.picked
              ? { backgroundColor: p.accent, borderColor: p.accent }
              : { borderColor: p.textFaint },
          ]}
        >
          {pick.picked && <Icon name="check" size={13} color={p.onAccent} />}
        </View>
      )}
      <View style={[styles.tile, { backgroundColor: tint ? `${tint}33` : p.accentSoft }]}>
        {style?.icon ? (
          <Text style={{ fontSize: 19 }}>{style.icon}</Text>
        ) : (
          <Icon name={note.locked ? "lock" : "file-text"} size={17} color={tint ?? p.accent} />
        )}
      </View>
      <View style={styles.main}>
        <View style={styles.top}>
          <Text style={styles.title} numberOfLines={1}>
            {noteTitle(note, t("emptyNote"))}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {note.childCount > 0 && (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                <Icon name="layers" size={12} color={p.textMuted} />
                <Text style={{ fontSize: 12.5, color: p.textMuted }}>{note.childCount}</Text>
              </View>
            )}
            <Text style={{ fontSize: 12.5, color: p.textMuted }}>
              {date(created ? note.createdAt : note.updatedAt)}
            </Text>
          </View>
        </View>
        {body !== "" && (
          <Text style={{ fontSize: 14, color: p.textSoft, lineHeight: 20 }} numberOfLines={2}>
            {body}
          </Text>
        )}
        {note.tags.length > 0 && (
          <Text style={{ fontSize: 12, fontWeight: "500", color: p.accent }} numberOfLines={1}>
            {tagSummary(note.tags)}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

/** A pinned note as a card: two to a row, and a card alone in its row takes the whole row. */
export function NoteCard({ note, pick }: { note: Row; pick?: Pick }) {
  const { t, date } = useT();
  const p = usePalette();
  const style = useStoreQuery((s) => s.listStyles()[note.id]);
  const tint = tintOf(style?.color ?? "");
  const body = note.snippet
    .split("\n")
    .filter((l) => l.trim() !== "")
    .slice(note.title.trim() ? 0 : 1)
    .join("\n");
  return (
    <Pressable
      onPress={() => (pick?.active ? pick.toggle() : router.push(`/note/${note.id}`))}
      onLongPress={pick ? () => pick.toggle() : undefined}
      accessibilityRole={pick?.active ? "checkbox" : "button"}
      accessibilityState={pick?.active ? { checked: pick.picked } : undefined}
      accessibilityHint={pick && !pick.active ? t("selectNote") : undefined}
      style={pressable([
        styles.card,
        {
          backgroundColor: pick?.picked ? p.fill : p.surface,
          borderColor: pick?.picked ? p.accent : p.hairline,
        },
      ])}
    >
      <View style={styles.top}>
        <View style={[styles.pin, { backgroundColor: tint ? `${tint}33` : p.accentSoft }]}>
          {style?.icon ? (
            <Text style={{ fontSize: 13 }}>{style.icon}</Text>
          ) : (
            <Icon name="bookmark" size={13} color={tint ?? p.accent} />
          )}
        </View>
        <Text style={{ fontSize: 12.5, color: p.textMuted }}>{date(note.updatedAt)}</Text>
      </View>
      <Text style={{ fontSize: 16, fontWeight: "700", lineHeight: 21 }} numberOfLines={2}>
        {noteTitle(note, t("emptyNote"))}
      </Text>
      {body !== "" && (
        <Text style={{ fontSize: 14, color: p.textSoft, lineHeight: 20 }} numberOfLines={4}>
          {body}
        </Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pickBox: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  tile: { width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  main: { flex: 1, gap: 3 },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  title: { fontSize: 15.5, fontWeight: "600", flexShrink: 1 },
  pin: { width: 24, height: 24, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  card: {
    flex: 1,
    minHeight: 128,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 8,
  },
});
