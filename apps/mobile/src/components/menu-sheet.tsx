/** A list of actions shown over the screen. */
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { Text } from "../ui/text";
import { useT } from "../store/provider";
import { dialogStyles, useDialogBox } from "./name-dialog";

export interface MenuAction {
  label: string;
  onPress: () => void;
  destructive?: boolean;
}

export function MenuSheet(p: {
  visible: boolean;
  title?: string;
  actions: MenuAction[];
  onClose: () => void;
}) {
  const { t } = useT();
  const box = useDialogBox();
  return (
    <Modal visible={p.visible} transparent animationType="fade" onRequestClose={p.onClose}>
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
    </Modal>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 15, fontWeight: "600", marginBottom: 8 },
  action: { paddingVertical: 12 },
  destructive: { color: "#c62828" },
  cancel: { opacity: 0.6 },
});
