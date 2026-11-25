/**
 * The floating bars (P14): the tab bar, and on the Checklist the quick-add bar above it. They are
 * glass, drawn over the screens.
 */
import { router, usePathname } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNewNote } from "../new-note";
import { useT } from "../store/provider";
import { Glass } from "./glass";
import { Icon, type IconName } from "./icon";
import { usePalette } from "./theme";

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
        <Pressable
          onPress={newNote}
          onLongPress={() => router.push("/templates")}
          accessibilityRole="button"
          accessibilityLabel={t("newNote")}
          accessibilityHint={t("newNoteHint")}
          style={[
            styles.fab,
            { bottom: bottom + 78, backgroundColor: p.accent, shadowColor: p.shadow },
          ]}
        >
          <Icon name="plus" size={24} color={p.onAccent} />
        </Pressable>
      )}
      <View style={[styles.tabs, { bottom }]} pointerEvents="box-none">
        <Glass radius={32} style={{ height: 64 }}>
          <View style={styles.tabRow} accessibilityRole="tablist">
            {TABS.map((it) => {
              const on = it.key === tab;
              const inner = (
                <View style={styles.tabInner}>
                  <Icon name={it.icon} size={21} color={on ? p.accent : p.textMuted} />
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

const styles = StyleSheet.create({
  tabs: { position: "absolute", left: 26, right: 26 },
  tabRow: { flex: 1, flexDirection: "row", padding: 5 },
  tab: { flex: 1 },
  tabInner: { flex: 1, alignItems: "center", justifyContent: "center", gap: 2 },
  quick: { position: "absolute", left: 16, right: 16, flexDirection: "row" },
  quickRow: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 18 },
  quickText: { flex: 1, fontSize: 14 },
  fab: {
    position: "absolute",
    right: 22,
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    shadowOpacity: 0.5,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
});
