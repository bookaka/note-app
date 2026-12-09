/** Folder actions in the drawer: new folder, and per folder new subfolder, rename, move, delete. */
import { useState } from "react";
import { Alert, Pressable, StyleSheet } from "react-native";
import { Text } from "../ui/text";
import { errorKey } from "../errors";
import type { FolderNode } from "../store";
import { useStore, useT } from "../store/provider";
import { useUiState } from "../ui-state";
import { FolderPicker } from "./folder-picker";
import { MenuSheet } from "./menu-sheet";
import { NameDialog } from "./name-dialog";
import { StylePicker } from "./style-picker";

export function NewFolderButton({ parentId }: { parentId: string | null }) {
  const { t } = useT();
  const store = useStore();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable onPress={() => setOpen(true)} hitSlop={8} accessibilityLabel={t("newFolder")}>
        <Text style={styles.plus}>＋</Text>
      </Pressable>
      {open && (
        <NameDialog
          visible
          title={t("newFolder")}
          onSubmit={(name) => store.createFolder(name, parentId)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function countNotes(node: FolderNode): number {
  return node.noteCount + node.children.reduce((n, c) => n + countNotes(c), 0);
}

export function FolderActionsButton({ folder }: { folder: FolderNode }) {
  const { t } = useT();
  const store = useStore();
  const { place, setPlace, toggleExpanded, expanded } = useUiState();
  const [mode, setMode] = useState<"menu" | "subfolder" | "rename" | "move" | "style" | null>(null);
  const fail = (e: unknown) => Alert.alert(t(errorKey(e)));
  const remove = () =>
    Alert.alert(
      t("delete"),
      t("confirmDeleteFolder", { name: folder.name, count: countNotes(folder) }),
      [
        { text: t("cancel"), style: "cancel" },
        {
          text: t("delete"),
          style: "destructive",
          onPress: () => {
            try {
              const branch = new Set(store.folderBranch(folder.id));
              store.deleteFolder(folder.id);
              if (place.kind === "folder" && place.id !== null && branch.has(place.id))
                setPlace({ kind: "all" });
            } catch (e) {
              fail(e);
            }
          },
        },
      ],
    );
  return (
    <>
      <Pressable onPress={() => setMode("menu")} hitSlop={8} accessibilityLabel={folder.name}>
        <Text style={styles.more}>⋯</Text>
      </Pressable>
      <MenuSheet
        visible={mode === "menu"}
        title={folder.name}
        onClose={() => setMode((m) => (m === "menu" ? null : m))}
        actions={[
          { label: t("newSubfolder"), onPress: () => setMode("subfolder") },
          { label: t("rename"), onPress: () => setMode("rename") },
          { label: t("move"), onPress: () => setMode("move") },
          { label: t("styleMenu"), onPress: () => setMode("style") },
          { label: t("delete"), onPress: remove, destructive: true },
        ]}
      />
      {mode === "style" && (
        <StylePicker
          title={folder.name}
          initial={store.listStyles()[folder.id]}
          onSave={(st) => store.setStyle(folder.id, st)}
          onClose={() => setMode(null)}
        />
      )}
      {mode === "subfolder" && (
        <NameDialog
          visible
          title={t("newSubfolder")}
          onSubmit={(name) => {
            store.createFolder(name, folder.id);
            if (!expanded.has(folder.id)) toggleExpanded(folder.id);
          }}
          onClose={() => setMode(null)}
        />
      )}
      {mode === "rename" && (
        <NameDialog
          visible
          title={t("rename")}
          initial={folder.name}
          onSubmit={(name) => store.renameFolder(folder.id, name)}
          onClose={() => setMode(null)}
        />
      )}
      {mode === "move" && (
        <FolderPicker
          visible
          title={t("moveTo")}
          exclude={new Set(store.folderBranch(folder.id))}
          onPick={(parentId) => {
            try {
              store.moveFolder(folder.id, parentId);
            } catch (e) {
              fail(e);
            }
          }}
          onClose={() => setMode(null)}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  plus: { fontSize: 20, paddingHorizontal: 4 },
  more: { fontSize: 18, paddingHorizontal: 6, opacity: 0.6 },
});
