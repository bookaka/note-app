/** A list of actions shown over the screen. */
import { GrabArea, GrabHandle, SwipeDownModal } from "../ui/swipe-dismiss";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "../ui/icon";
import { Text } from "../ui/text";
import { usePalette } from "../ui/theme";
import { useT } from "../store/provider";
import { dialogStyles, useDialogBox } from "./name-dialog";

export interface MenuAction {
  label: string;
  onPress: () => void;
  destructive?: boolean;
  /** Shown in the grouped menu. */
  icon?: IconName;
}

export interface MenuSection {
  title: string;
  actions: MenuAction[];
}

export function MenuSheet(p: {
  visible: boolean;
  title?: string;
  actions: MenuAction[];
  /** With sections the menu opens as a tall sheet: quick actions as tiles, then titled groups. */
  quick?: MenuAction[];
  sections?: MenuSection[];
  onClose: () => void;
}) {
  const { t } = useT();
  const box = useDialogBox();
  if (p.sections) {
    return (
      <GroupedMenu
        visible={p.visible}
        title={p.title}
        quick={p.quick ?? []}
        sections={p.sections}
        onClose={p.onClose}
      />
    );
  }
  return (
    <Modal visible={p.visible} transparent animationType="fade" onRequestClose={p.onClose}>
      <SwipeDownModal onClose={p.onClose}>
        <Pressable style={dialogStyles.backdrop} onPress={p.onClose}>
          <View style={[dialogStyles.box, box]}>
            {p.title !== undefined && (
              <Text style={styles.title} numberOfLines={1}>
                {p.title}
              </Text>
            )}
            {p.actions.map((a) => (
              <Pressable
                key={a.label}
                style={styles.action}
                onPress={() => {
                  p.onClose();
                  a.onPress();
                }}
              >
                <Text style={a.destructive ? styles.destructive : undefined}>{a.label}</Text>
              </Pressable>
            ))}
            <Pressable style={styles.action} onPress={p.onClose}>
              <Text style={styles.cancel}>{t("cancel")}</Text>
            </Pressable>
          </View>
        </Pressable>
      </SwipeDownModal>
    </Modal>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 15, fontWeight: "600", marginBottom: 8 },
  action: { paddingVertical: 12 },
  destructive: { color: "#e5564a" },
  cancel: { opacity: 0.6 },
  scrim: { flex: 1 },
  panel: { flex: 1, borderTopLeftRadius: 28, borderTopRightRadius: 28, overflow: "hidden" },
  panelHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingVertical: 16,
    gap: 12,
  },
  panelTitle: { flex: 1, fontSize: 18, fontWeight: "700" },
  close: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  body: { paddingHorizontal: 16, paddingBottom: 24, gap: 18 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  tile: {
    flexBasis: "47%",
    flexGrow: 1,
    minHeight: 76,
    borderRadius: 18,
    padding: 14,
    gap: 8,
    justifyContent: "space-between",
  },
  tileLabel: { fontSize: 13.5, fontWeight: "600" },
  sectionTitle: { fontSize: 12, fontWeight: "600", letterSpacing: 0.6, paddingHorizontal: 6 },
  group: { borderRadius: 18, overflow: "hidden" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 16,
    minHeight: 52,
  },
  rowLabel: { fontSize: 15.5, flex: 1 },
});

function GroupedMenu(p: {
  visible: boolean;
  title?: string;
  quick: MenuAction[];
  sections: MenuSection[];
  onClose: () => void;
}) {
  const { t } = useT();
  const pal = usePalette();
  const insets = useSafeAreaInsets();
  const run = (a: MenuAction) => {
    p.onClose();
    a.onPress();
  };
  return (
    <Modal visible={p.visible} transparent animationType="slide" onRequestClose={p.onClose}>
      <SwipeDownModal onClose={p.onClose} handleOnly>
        <View style={[styles.scrim, { backgroundColor: pal.scrim }]}>
          <Pressable
            style={{ height: insets.top + 36 }}
            onPress={p.onClose}
            accessibilityLabel={t("close")}
          />
          <View
            style={[styles.panel, { backgroundColor: pal.surface, paddingBottom: insets.bottom }]}
          >
            <GrabArea>
              <GrabHandle />
              <View style={styles.panelHeader}>
                <Text style={styles.panelTitle} numberOfLines={1}>
                  {p.title ?? ""}
                </Text>
                <Pressable
                  onPress={p.onClose}
                  accessibilityRole="button"
                  accessibilityLabel={t("close")}
                  hitSlop={10}
                  style={[styles.close, { backgroundColor: pal.accentSoft }]}
                >
                  <Icon name="x" size={18} color={pal.text} />
                </Pressable>
              </View>
            </GrabArea>
            <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
              {p.quick.length > 0 && (
                <View style={styles.tiles}>
                  {p.quick.map((a) => (
                    <Pressable
                      key={a.label}
                      onPress={() => run(a)}
                      accessibilityRole="button"
                      style={[styles.tile, { backgroundColor: pal.accentSoft }]}
                    >
                      {a.icon && <Icon name={a.icon} size={22} color={pal.accent} />}
                      <Text style={styles.tileLabel} numberOfLines={2}>
                        {a.label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              )}
              {p.sections
                .filter((sec) => sec.actions.length > 0)
                .map((sec) => (
                  <View key={sec.title} style={{ gap: 6 }}>
                    <Text style={[styles.sectionTitle, { color: pal.textFaint }]}>
                      {sec.title.toUpperCase()}
                    </Text>
                    <View style={[styles.group, { backgroundColor: pal.fill }]}>
                      {sec.actions.map((a, i) => (
                        <Pressable
                          key={a.label}
                          onPress={() => run(a)}
                          accessibilityRole="button"
                          style={[
                            styles.row,
                            i > 0 && {
                              borderTopWidth: StyleSheet.hairlineWidth,
                              borderColor: pal.hairline,
                            },
                          ]}
                        >
                          {a.icon && (
                            <Icon
                              name={a.icon}
                              size={19}
                              color={a.destructive ? pal.danger : pal.textMuted}
                            />
                          )}
                          <Text style={[styles.rowLabel, a.destructive && { color: pal.danger }]}>
                            {a.label}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ))}
            </ScrollView>
          </View>
        </View>
      </SwipeDownModal>
    </Modal>
  );
}
