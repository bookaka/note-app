/** Pick a colour and an icon for a note or a folder. */
import { GrabArea, GrabHandle, SwipeDownModal } from "../ui/swipe-dismiss";
import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { STYLE_COLORS, STYLE_ICONS, type Style } from "../store";
import { useT } from "../store/provider";
import { Icon } from "../ui/icon";
import { STYLE_HEX } from "../ui/style-colors";
import { Text } from "../ui/text";
import { usePalette } from "../ui/theme";

export function StylePicker({
  title,
  initial,
  onSave,
  onClose,
}: {
  title: string;
  initial: Style | undefined;
  onSave: (style: Style | null) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const p = usePalette();
  const [color, setColor] = useState<Style["color"]>(initial?.color ?? "");
  const [icon, setIcon] = useState(initial?.icon ?? "");
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <SwipeDownModal onClose={onClose} handleOnly>
        <View style={[styles.scrim, { backgroundColor: p.scrim }]}>
          <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel={t("close")} />
          <View style={[styles.panel, { backgroundColor: p.surface }]}>
            <GrabArea>
              <GrabHandle />
              <Text style={styles.title} numberOfLines={1}>
                {title}
              </Text>
            </GrabArea>
            <Text style={[styles.label, { color: p.textFaint }]}>{t("styleColor")}</Text>
            <View style={styles.row}>
              <Pressable
                onPress={() => setColor("")}
                accessibilityRole="radio"
                accessibilityState={{ checked: color === "" }}
                accessibilityLabel={t("styleNone")}
                style={[
                  styles.dot,
                  { borderColor: color === "" ? p.accent : p.border, borderWidth: 2 },
                ]}
              >
                <Icon name="slash" size={14} color={p.textMuted} />
              </Pressable>
              {STYLE_COLORS.map((c) => (
                <Pressable
                  key={c}
                  onPress={() => setColor(c)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: color === c }}
                  accessibilityLabel={c}
                  style={[
                    styles.dot,
                    {
                      backgroundColor: STYLE_HEX[c],
                      borderColor: color === c ? p.text : "transparent",
                      borderWidth: 2,
                    },
                  ]}
                />
              ))}
            </View>
            <Text style={[styles.label, { color: p.textFaint }]}>{t("styleIcon")}</Text>
            <ScrollView style={{ maxHeight: 190 }} contentContainerStyle={styles.row}>
              <Pressable
                onPress={() => setIcon("")}
                accessibilityRole="radio"
                accessibilityState={{ checked: icon === "" }}
                accessibilityLabel={t("styleNone")}
                style={[styles.emoji, { borderColor: icon === "" ? p.accent : p.border }]}
              >
                <Icon name="slash" size={16} color={p.textMuted} />
              </Pressable>
              {STYLE_ICONS.map((e) => (
                <Pressable
                  key={e}
                  onPress={() => setIcon(e)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: icon === e }}
                  style={[styles.emoji, { borderColor: icon === e ? p.accent : p.border }]}
                >
                  <Text style={{ fontSize: 20 }}>{e}</Text>
                </Pressable>
              ))}
            </ScrollView>
            <View style={styles.actions}>
              <Pressable onPress={onClose} accessibilityRole="button" style={styles.btn}>
                <Text style={{ color: p.textMuted, fontWeight: "600" }}>{t("cancel")}</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  onSave(color === "" && icon === "" ? null : { color, icon });
                  onClose();
                }}
                accessibilityRole="button"
                style={[styles.btn, { backgroundColor: p.accent }]}
              >
                <Text style={{ color: p.onAccent, fontWeight: "700" }}>{t("save")}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </SwipeDownModal>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, justifyContent: "flex-end" },
  panel: { borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20, gap: 10 },
  title: { fontSize: 18, fontWeight: "700" },
  label: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.6,
    marginTop: 6,
    textTransform: "uppercase",
  },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  dot: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
  emoji: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 10 },
  btn: {
    paddingHorizontal: 18,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
  },
});
