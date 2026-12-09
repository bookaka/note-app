/** Pick a folder from the tree (or the top level); some folders can be left out. */
import { GrabArea, GrabHandle, SwipeDownModal } from "../ui/swipe-dismiss";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "../ui/text";
import type { FolderNode } from "../store";
import { useStoreQuery, useT } from "../store/provider";
import { dialogStyles, useDialogBox } from "./name-dialog";

export function FolderPicker(p: {
  visible: boolean;
  title: string;
  exclude?: Set<string>;
  onPick: (folderId: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const box = useDialogBox();
  const tree = useStoreQuery((s) => s.folderTree());
  const rows: { node: FolderNode; depth: number }[] = [];
  const walk = (nodes: FolderNode[], depth: number) => {
    for (const node of nodes) {
      if (p.exclude?.has(node.id)) continue;
      rows.push({ node, depth });
      walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);
  const pick = (id: string | null) => {
    p.onClose();
    p.onPick(id);
  };
  return (
    <Modal visible={p.visible} transparent animationType="fade" onRequestClose={p.onClose}>
      <SwipeDownModal onClose={p.onClose} handleOnly>
        <View style={dialogStyles.backdrop}>
          <View style={[dialogStyles.box, styles.box, box]}>
            <GrabArea>
              <GrabHandle />
              <Text style={styles.title}>{p.title}</Text>
            </GrabArea>
            <ScrollView>
              <Pressable style={styles.row} onPress={() => pick(null)}>
                <Text>{t("topLevel")}</Text>
              </Pressable>
              {rows.map(({ node, depth }) => (
                <Pressable
                  key={node.id}
                  style={[styles.row, { paddingLeft: depth * 16 }]}
                  onPress={() => pick(node.id)}
                >
                  <Text numberOfLines={1}>📁 {node.name}</Text>
                </Pressable>
              ))}
            </ScrollView>
            <Pressable style={styles.row} onPress={p.onClose}>
              <Text style={styles.cancel}>{t("cancel")}</Text>
            </Pressable>
          </View>
        </View>
      </SwipeDownModal>
    </Modal>
  );
}

const styles = StyleSheet.create({
  box: { maxHeight: "80%" },
  title: { fontSize: 17, fontWeight: "600", marginBottom: 8 },
  row: { paddingVertical: 10 },
  cancel: { opacity: 0.6 },
});
