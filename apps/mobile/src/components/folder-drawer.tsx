/** The drawer: the account line, all notes, the folder tree (expand, collapse, select), tags, teams, trash and settings. */
import { DrawerContentScrollView, type DrawerContentComponentProps } from "expo-router/drawer";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { FolderNode } from "../store";
import { useStoreQuery, useT } from "../store/provider";
import { useNotices, useSession } from "../sync/provider";
import { SyncStatusLine } from "./sync-status";
import { useUiState } from "../ui-state";
import { FolderActionsButton, NewFolderButton } from "./folder-actions";

export function FolderDrawer(props: DrawerContentComponentProps) {
  const { t } = useT();
  const tree = useStoreQuery((s) => s.folderTree());
  const tags = useStoreQuery((s) => s.listTags());
  const { place, setPlace } = useUiState();
  const { state, email } = useSession();
  const notices = useNotices();
  const go = (screen: string) => {
    props.navigation.navigate(screen);
    props.navigation.closeDrawer();
  };
  const show = (p: typeof place) => {
    setPlace(p);
    go("index");
  };
  return (
    <DrawerContentScrollView {...props}>
      <Item
        label={state !== "signed_out" && email !== null ? email : t("notSignedIn")}
        detail={state === "ended" ? "!" : undefined}
        onPress={() => go("settings")}
      />
      <SyncStatusLine />
      <View style={styles.separator} />
      <Item
        label={t("allNotes")}
        active={place.kind === "all"}
        onPress={() => show({ kind: "all" })}
      />
      <View style={styles.header}>
        <Text style={styles.headerText}>{t("folders")}</Text>
        <NewFolderButton parentId={null} />
      </View>
      {tree.map((node) => (
        <FolderRow
          key={node.id}
          node={node}
          depth={0}
          onSelect={(id) => show({ kind: "folder", id })}
        />
      ))}
      {tags.length > 0 && (
        <View style={styles.header}>
          <Text style={styles.headerText}>{t("tags")}</Text>
        </View>
      )}
      {tags.map(({ tag, count }) => (
        <Item
          key={tag}
          label={`# ${tag}`}
          detail={String(count)}
          active={place.kind === "tag" && place.tag === tag}
          onPress={() => show({ kind: "tag", tag })}
        />
      ))}
      <View style={styles.separator} />
      {notices.items.length > 0 && (
        <Item
          label={`🔔 ${t("notices")}`}
          detail={String(notices.items.length)}
          onPress={() => go("notices")}
        />
      )}
      <Item label={`👥 ${t("teams")}`} onPress={() => go("teams")} />
      <Item label={`✨ ${t("askAi")}`} onPress={() => go("ask")} />
      <Item label={`🗑 ${t("trash")}`} onPress={() => go("trash")} />
      <Item label={`⚙ ${t("settings")}`} onPress={() => go("settings")} />
    </DrawerContentScrollView>
  );
}

function FolderRow({
  node,
  depth,
  onSelect,
}: {
  node: FolderNode;
  depth: number;
  onSelect: (id: string) => void;
}) {
  const { place, expanded, toggleExpanded } = useUiState();
  const open = expanded.has(node.id);
  const active = place.kind === "folder" && place.id === node.id;
  return (
    <>
      <View style={[styles.row, { paddingLeft: 12 + depth * 16 }, active && styles.active]}>
        <Pressable
          onPress={() => toggleExpanded(node.id)}
          hitSlop={8}
          style={styles.chevron}
          disabled={node.children.length === 0}
          accessibilityRole="button"
        >
          <Text style={styles.chevronText}>
            {node.children.length === 0 ? " " : open ? "▾" : "▸"}
          </Text>
        </Pressable>
        <Pressable style={styles.name} onPress={() => onSelect(node.id)}>
          <Text numberOfLines={1} style={active ? styles.activeText : undefined}>
            {node.name}
            {active ? " ●" : ""}
          </Text>
        </Pressable>
        <Text style={styles.count}>{node.noteCount > 0 ? node.noteCount : ""}</Text>
        <FolderActionsButton folder={node} />
      </View>
      {open &&
        node.children.map((child) => (
          <FolderRow key={child.id} node={child} depth={depth + 1} onSelect={onSelect} />
        ))}
    </>
  );
}

function Item(p: { label: string; detail?: string; active?: boolean; onPress: () => void }) {
  return (
    <Pressable style={[styles.row, styles.item, p.active && styles.active]} onPress={p.onPress}>
      <Text style={[styles.name, p.active && styles.activeText]} numberOfLines={1}>
        {p.label}
      </Text>
      {p.detail !== undefined && <Text style={styles.count}>{p.detail}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 4,
  },
  headerText: { fontSize: 12, fontWeight: "600", opacity: 0.6, textTransform: "uppercase" },
  row: { flexDirection: "row", alignItems: "center", minHeight: 40, paddingRight: 8 },
  item: { paddingLeft: 16 },
  active: { backgroundColor: "rgba(80,120,255,0.12)" },
  activeText: { fontWeight: "600" },
  chevron: { width: 20, alignItems: "center" },
  chevronText: { fontSize: 14 },
  name: { flex: 1, paddingVertical: 8 },
  count: { opacity: 0.5, marginHorizontal: 6 },
  separator: { height: 1, backgroundColor: "rgba(127,127,127,0.25)", marginVertical: 8 },
});
