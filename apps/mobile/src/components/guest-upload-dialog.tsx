/**
 * After sign-in, when this device has notes made before signing in: upload them to the account
 * (they move into the account's space in one transaction and are sent by the normal sync) or keep
 * them on the device, hidden while signed in.
 */
import { SwipeDownModal } from "../ui/swipe-dismiss";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { Text } from "../ui/text";
import { useStore, useT } from "../store/provider";
import { dialogStyles, useDialogBox } from "./name-dialog";

export function GuestUploadDialog(p: { visible: boolean; onClose: () => void }) {
  const { t } = useT();
  const box = useDialogBox();
  const store = useStore();
  const count = p.visible ? store.spaceCounts("guest").notes : 0;
  const upload = () => {
    store.adoptGuest(store.space);
    p.onClose();
  };
  return (
    <Modal visible={p.visible} transparent animationType="fade" onRequestClose={p.onClose}>
      <SwipeDownModal onClose={p.onClose}>
        <View style={styles.backdrop}>
          <View style={[styles.box, box]}>
            <Text style={styles.title}>{t("uploadGuestTitle", { count })}</Text>
            <Text>{t("uploadGuestBody")}</Text>
            <View style={styles.buttons}>
              <Pressable onPress={p.onClose} style={styles.button}>
                <Text>{t("notNow")}</Text>
              </Pressable>
              <Pressable onPress={upload} style={styles.button}>
                <Text style={styles.primary}>{t("upload")}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </SwipeDownModal>
    </Modal>
  );
}

/** Whether the guest space holds anything worth offering to upload. */
export function hasGuestRows(counts: { notes: number; folders: number }): boolean {
  return counts.notes + counts.folders > 0;
}

const styles = StyleSheet.create({
  ...dialogStyles,
  title: { fontSize: 17, fontWeight: "600", marginBottom: 12 },
  buttons: { flexDirection: "row", justifyContent: "flex-end", marginTop: 16 },
  button: { paddingHorizontal: 12, paddingVertical: 8 },
  primary: { fontWeight: "600", color: "#6E78D6" },
});
