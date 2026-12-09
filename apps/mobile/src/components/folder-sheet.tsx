/** The folder tree and tags (P14): choose what the Notes tab shows, and manage folders. */
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "../ui/text";
import type { FolderNode } from "../store";
import { useStoreQuery, useT } from "../store/provider";
import { Icon } from "../ui/icon";
import { SectionLabel } from "../ui/kit";
import { usePalette } from "../ui/theme";
import { useUiState, type UiState } from "../ui-state";
import { FolderActionsButton, NewFolderButton } from "./folder-actions";

export function FolderList({ onPick }: { onPick: (place: UiState["place"]) => void }) {
  const { t } = useT();
  const p = usePalette();
  const tree = useStoreQuery((s) => s.folderTree());
  const tags = useStoreQuery((s) => s.listTags());
  const { place } = useUiState();
  return (
    <View style={{ gap: 4 }}>
      <Item
        label={t("allNotes")}
        icon="layers"
        active={place.kind === "all"}
        onPress={() => onPick({ kind: "all" })}
      />
      <View style={styles.header}>
        <SectionLabel>{t("folders")}</SectionLabel>
        <NewFolderButton parentId={null} />
      </View>
      {tree.map((node) => (
        <FolderRow
          key={node.id}
          node={node}
          depth={0}
          onSelect={(id) => onPick({ kind: "folder", id })}
        />
      ))}
      {tags.length > 0 && (
        <View style={styles.header}>
          <SectionLabel>{t("tags")}</SectionLabel>
        </View>
      )}
      {tags.map(({ tag, count }) => (
        <Item
          key={tag}
          label={`# ${tag}`}
          detail={String(count)}
          active={place.kind === "tag" && place.tag === tag}
          onPress={() => onPick({ kind: "tag", tag })}
        />
      ))}
      <View style={{ height: 1, backgroundColor: p.hairline, marginVertical: 8 }} />
    </View>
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
  const p = usePalette();
  const { place, expanded, toggleExpanded } = useUiState();
  const open = expanded.has(node.id);
  const active = place.kind === "folder" && place.id === node.id;
  return (
    <>
      <View
        style={[
          styles.row,
          { paddingLeft: 10 + depth * 18, backgroundColor: active ? p.accentSoft : "transparent" },
        ]}
      >
        <Pressable
          onPress={() => toggleExpanded(node.id)}
          hitSlop={8}
          style={styles.chevron}
          disabled={node.children.length === 0}
          accessibilityRole="button"
        >
          {node.children.length > 0 && (
            <Icon name={open ? "chevron-down" : "chevron-right"} size={16} color={p.textMuted} />
          )}
        </Pressable>
        <Pressable style={styles.name} onPress={() => onSelect(node.id)}>
          <Text
            numberOfLines={1}
            style={{ fontWeight: active ? "700" : "400", color: active ? p.accent : p.text }}
          >
            {node.name}
          </Text>
        </Pressable>
        <Text style={{ color: p.textFaint, marginHorizontal: 6 }}>
          {node.noteCount > 0 ? node.noteCount : ""}
        </Text>
        <FolderActionsButton folder={node} />
      </View>
      {open &&
        node.children.map((child) => (
          <FolderRow key={child.id} node={child} depth={depth + 1} onSelect={onSelect} />
        ))}
    </>
  );
}

function Item(props: {
  label: string;
  icon?: "layers";
  detail?: string;
  active?: boolean;
  onPress: () => void;
}) {
  const p = usePalette();
  return (
    <Pressable
      style={[
        styles.row,
        { paddingLeft: 12, backgroundColor: props.active ? p.accentSoft : "transparent" },
      ]}
      onPress={props.onPress}
      accessibilityRole="button"
    >
      {props.icon && (
        <Icon name={props.icon} size={16} color={props.active ? p.accent : p.textMuted} />
      )}
      <Text
        style={[
          styles.name,
          { fontWeight: props.active ? "700" : "400", color: props.active ? p.accent : p.text },
        ]}
        numberOfLines={1}
      >
        {props.label}
      </Text>
      {props.detail !== undefined && (
        <Text style={{ color: p.textFaint, marginHorizontal: 6 }}>{props.detail}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 14,
    paddingRight: 8,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 42,
    paddingRight: 8,
    borderRadius: 12,
    gap: 8,
  },
  chevron: { width: 20, alignItems: "center" },
  name: { flex: 1, paddingVertical: 8 },
});
