/**
 * The floating bars (P14): the tab bar, and on the Checklist the quick-add bar above it. They are
 * glass, drawn over the screens.
 */
import { router, usePathname } from "expo-router";
import { useEffect, useRef } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "./text";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
  ZoomIn,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNewNote } from "../new-note";
import { useT } from "../store/provider";
import { Glass } from "./glass";
import { Icon, type IconName } from "./icon";
import { pressable } from "./motion";
import { usePalette } from "./theme";

/** The icon of a tab: it gives a small bounce when the tab becomes the chosen one. */
function TabIcon({ name, on, color }: { name: IconName; on: boolean; color: string }) {
  const scale = useSharedValue(1);
  const was = useRef(on);
  useEffect(() => {
    if (on && !was.current) {
      scale.value = withSequence(
        withTiming(0.8, { duration: 90 }),
        withSpring(1, { damping: 7, stiffness: 240 }),
      );
    }
    was.current = on;
  }, [on, scale]);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Animated.View style={style}>
      <Icon name={name} size={21} color={color} />
    </Animated.View>
  );
}

export type TabKey = "index" | "calendar" | "notes" | "search";

const TABS: {
  key: TabKey;
  href: string;
  icon: IconName;
  label: "tabChecklist" | "tabCalendar" | "tabNotes" | "tabSearch";
}[] = [
  { key: "index", href: "/", icon: "check-circle", label: "tabChecklist" },
  { key: "calendar", href: "/calendar", icon: "calendar", label: "tabCalendar" },
  { key: "notes", href: "/notes", icon: "file-text", label: "tabNotes" },
  { key: "search", href: "/search", icon: "search", label: "tabSearch" },
];

export function tabOf(path: string): TabKey {
  if (path.startsWith("/calendar")) return "calendar";
  if (path.startsWith("/notes")) return "notes";
  if (path.startsWith("/search")) return "search";
  return "index";
}

/** How much room a screen leaves at the bottom so its last row clears the bars. */
export const BAR_SPACE = 190;

export function FloatingBars() {
  const p = usePalette();
  const { t } = useT();
  const insets = useSafeAreaInsets();
  const tab = tabOf(usePathname());
  const newNote = useNewNote();
  const bottom = Math.max(insets.bottom, 10) + 8;
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {tab === "index" && (
        <View style={[styles.quick, { bottom: bottom + 72 }]} pointerEvents="box-none">
          <Pressable
            style={{ flex: 1 }}
            onPress={() => router.push("/quick-add")}
            accessibilityRole="button"
            accessibilityLabel={t("addTask")}
          >
            <Glass radius={27} style={{ height: 54 }} interactive>
              <View style={styles.quickRow}>
                <Icon name="plus" size={18} color={p.accent} />
                <Text style={[styles.quickText, { color: p.textMuted }]}>{t("addTask")}</Text>
                <Icon name="mic" size={18} color={p.textMuted} />
              </View>
            </Glass>
          </Pressable>
        </View>
      )}
      {tab === "notes" && (
        <Animated.View
          key="fab"
          entering={ZoomIn.springify().damping(14)}
          style={[styles.fabWrap, { bottom: bottom + 78 }]}
        >
          <View style={[styles.fabShadow, { backgroundColor: p.pink }]} pointerEvents="none" />
          <Pressable
            onPress={newNote}
            onLongPress={() => router.push("/templates")}
            accessibilityRole="button"
            accessibilityLabel={t("newNote")}
            accessibilityHint={t("newNoteHint")}
            style={pressable([styles.fab, { backgroundColor: p.accent, borderColor: INK }])}
          >
            <Icon name="plus" size={24} color={p.onAccent} />
          </Pressable>
        </Animated.View>
      )}
      <View style={[styles.tabs, { bottom }]} pointerEvents="box-none">
        <Glass radius={32} style={{ height: 64 }}>
          <View style={styles.tabRow} accessibilityRole="tablist">
            {TABS.map((it) => {
              const on = it.key === tab;
              const inner = (
                <View style={styles.tabInner}>
                  <TabIcon name={it.icon} on={on} color={on ? p.accent : p.textMuted} />
                  <Text
                    style={{
                      fontSize: 10,
                      fontWeight: on ? "700" : "500",
                      color: on ? p.accent : p.textMuted,
                    }}
                    numberOfLines={1}
                  >
                    {t(it.label)}
                  </Text>
                </View>
              );
              return (
                <Pressable
                  key={it.key}
                  onPress={() => router.navigate(it.href as never)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={t(it.label)}
                  style={styles.tab}
                >
                  {on ? (
                    <Glass radius={27} raised style={{ flex: 1 }}>
                      {inner}
                    </Glass>
                  ) : (
                    inner
                  )}
                </Pressable>
              );
            })}
          </View>
        </Glass>
      </View>
    </View>
  );
}

/** The ink of the icon, the same in light and dark. */
const INK = "#121016";

const styles = StyleSheet.create({
  tabs: { position: "absolute", left: 26, right: 26 },
  tabRow: { flex: 1, flexDirection: "row", padding: 5 },
  tab: { flex: 1 },
  tabInner: { flex: 1, alignItems: "center", justifyContent: "center", gap: 2 },
  quick: { position: "absolute", left: 16, right: 16, flexDirection: "row" },
  quickRow: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 18 },
  quickText: { flex: 1, fontSize: 14 },
  fabWrap: { position: "absolute", right: 22 },
  // the calmnote signature: an ink edge and a hard pink shadow (a plain view, so it is the same on Android)
  fabShadow: { position: "absolute", left: 3, top: 3, width: 56, height: 56, borderRadius: 28 },
  fab: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
