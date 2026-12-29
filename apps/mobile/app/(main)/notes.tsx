/** The notes (P14): folders as rows you open (with a breadcrumb), pinned cards, then the notes. */
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "../../src/ui/text";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NewFolderButton } from "../../src/components/folder-actions";
import { NoteCard, NoteRow, type Pick } from "../../src/components/note-row";
import { NOTE_SORTS, noteSortOf, sortNotes, type FolderNode, type NoteSort } from "../../src/store";
import type { MessageKey } from "../../src/i18n";
import { errorKey } from "../../src/errors";
import { useNewNote } from "../../src/new-note";
import { CameraDeniedError, noteFromScan, scanPhoto } from "../../src/scan-note";
import { useSession } from "../../src/sync/provider";
import { useGrowing } from "../../src/ui/growing";
import { Icon } from "../../src/ui/icon";
import { Appear, pressable } from "../../src/ui/motion";
import { tintOf } from "../../src/ui/style-colors";
import { useStore, useStoreQuery, useT } from "../../src/store/provider";
import { useToast } from "../../src/ui/toast";
import { useUiState } from "../../src/ui-state";
import {
  Button,
  Card,
  Divider,
  EmptyState,
  GlassButton,
  Screen,
  SectionLabel,
  Title,
} from "../../src/ui/kit";
import { BAR_SPACE } from "../../src/ui/tab-bar";
import { usePullRefresh } from "../../src/ui/pull-refresh";
import { usePalette } from "../../src/ui/theme";

/** The folder with this id in the tree, and the folders from the top down to it. */
function findPath(nodes: FolderNode[], id: string, trail: FolderNode[] = []): FolderNode[] | null {
  for (const n of nodes) {
    const here = [...trail, n];
    if (n.id === id) return here;
    const deeper = findPath(n.children, id, here);
    if (deeper) return deeper;
  }
  return null;
}

function countNotes(node: FolderNode): number {
  return node.noteCount + node.children.reduce((n, c) => n + countNotes(c), 0);
}

const SORT_LABEL: Record<NoteSort, MessageKey> = {
  updated: "sortUpdated",
  created: "sortCreated",
  title: "sortTitle",
};

const FOLDER_TINTS = ["#E0B15C", "#6CC9A0", "#F08A7E", "#97A1F5", "#C79BF2", "#6CB8E0"];

export default function NotesScreen() {
  const { t } = useT();
  const p = usePalette();
  const newNote = useNewNote();
  const store = useStore();
  const showToast = useToast();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const selecting = picked.size > 0;
  const pickOf = (id: string): Pick => ({
    active: selecting,
    picked: picked.has(id),
    toggle: () =>
      setPicked((cur) => {
        const next = new Set(cur);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
  });
  const deleteSelected = () => {
    const ids = [...picked];
    store.deleteNotes(ids);
    setPicked(new Set());
    showToast({
      message: ids.length === 1 ? t("noteDeleted") : t("notesDeleted", { count: ids.length }),
      actionLabel: t("undo"),
      onAction: () => store.restoreNotes(ids),
      duration: 8000, // long enough to read it and to reach for Undo
    });
  };
  const refresh = usePullRefresh();
  const insets = useSafeAreaInsets();
  const { place, setPlace } = useUiState();
  // another folder or tag is another list: what was ticked in the last one is not on screen now
  const placeKey =
    place.kind === "folder" ? `f:${place.id}` : place.kind === "tag" ? `t:${place.tag}` : "all";
  useEffect(() => setPicked(new Set()), [placeKey]);
  const { syncNow } = useSession();
  const listed = useStoreQuery((s) => s.listNotes(place));
  const sort = useStoreQuery((s) => noteSortOf(s.getSetting("noteSort")));
  const notes = useMemo(() => sortNotes(listed, sort), [listed, sort]);
  const nextSort = () =>
    store.setSetting("noteSort", NOTE_SORTS[(NOTE_SORTS.indexOf(sort) + 1) % NOTE_SORTS.length]!);
  // a photo read on the phone becomes a note in the place being shown
  const scan = (source: "camera" | "library") => {
    void scanPhoto(source)
      .then((s) => {
        if (!s) return;
        const id = noteFromScan(store, s, {
          folderId: place.kind === "folder" ? place.id : null,
          tags: place.kind === "tag" ? [place.tag] : [],
        });
        if (s.text.trim() === "") showToast({ message: t("scanNoText") });
        void syncNow().catch(() => undefined); // sends the photo
        router.push(`/note/${id}`);
      })
      .catch((e: unknown) =>
        Alert.alert(t(e instanceof CameraDeniedError ? "cameraDenied" : errorKey(e))),
      );
  };
  const askScan = () =>
    Alert.alert(t("scanToNote"), t("scanToNoteHint"), [
      { text: t("takePhoto"), onPress: () => scan("camera") },
      { text: t("scanFromLibrary"), onPress: () => scan("library") },
      { text: t("cancel"), style: "cancel" },
    ]);
  const roots = useStoreQuery((s) => s.folderTree());
  const folderName = useStoreQuery((s) =>
    place.kind === "folder" && place.id !== null ? s.getFolder(place.id)?.name : undefined,
  );
  const title =
    place.kind === "tag"
      ? `# ${place.tag}`
      : (folderName ?? (place.kind === "all" ? t("tabNotes") : t("topLevel")));
  const path = place.kind === "folder" && place.id !== null ? findPath(roots, place.id) : null;
  const current = path ? path[path.length - 1] : undefined;
  const folders = place.kind === "tag" ? [] : current ? current.children : roots;
  const itemStyles = useStoreQuery((s) => s.listStyles());
  const pinned = notes.filter((n) => n.pinned);
  const rest = notes.filter((n) => !n.pinned);
  const growing = useGrowing(rest.length, placeKey);

  const pairs: (typeof pinned)[] = [];
  for (let i = 0; i < pinned.length; i += 2) pairs.push(pinned.slice(i, i + 2));

  return (
    <Screen>
      <ScrollView
        refreshControl={refresh}
        onScroll={growing.onScroll}
        scrollEventThrottle={100}
        contentContainerStyle={{
          paddingTop: insets.top + 14,
          paddingBottom: BAR_SPACE + 20,
          gap: 12,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={{ paddingHorizontal: 20, gap: 10 }}>
          {path && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={styles.crumbs}>
                <Pressable onPress={() => setPlace({ kind: "all" })} hitSlop={8}>
                  <Text style={{ fontSize: 13, color: p.textMuted }}>{t("tabNotes")}</Text>
                </Pressable>
                {path.map((f, i) => (
                  <View key={f.id} style={styles.crumbs}>
                    <Icon name="chevron-right" size={13} color={p.textFaint} />
                    <Pressable
                      onPress={() => setPlace({ kind: "folder", id: f.id })}
                      hitSlop={8}
                      disabled={i === path.length - 1}
                    >
                      <Text
                        style={{
                          fontSize: 13,
                          color: i === path.length - 1 ? p.text : p.textMuted,
                          fontWeight: i === path.length - 1 ? "600" : "400",
                        }}
                      >
                        {f.name}
                      </Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            </ScrollView>
          )}
          {/* selecting covers the header instead of pushing the page down */}
          <View>
            <View
              style={styles.header}
              importantForAccessibility={selecting ? "no-hide-descendants" : "auto"}
            >
              <Title style={{ flex: 1 }}>{title}</Title>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
                <GlassButton icon="camera" label={t("scanToNote")} onPress={askScan} />
                <NewFolderButton parentId={current?.id ?? null} />
                <GlassButton
                  icon="folder"
                  label={t("folders")}
                  onPress={() => router.push("/folders")}
                />
              </View>
            </View>
            {selecting && (
              <View
                style={[styles.selectBar, { backgroundColor: p.surface, borderColor: p.hairline }]}
              >
                <Text style={{ flex: 1, fontWeight: "600" }} accessibilityLiveRegion="polite">
                  {t("selectedNotes", { count: picked.size })}
                </Text>
                <Pressable
                  onPress={deleteSelected}
                  accessibilityRole="button"
                  accessibilityLabel={t("deleteSelected")}
                  hitSlop={8}
                  style={styles.selectAction}
                >
                  <Icon name="trash-2" size={18} color={p.danger} />
                  <Text style={{ color: p.danger, fontWeight: "700" }}>{t("delete")}</Text>
                </Pressable>
                <Pressable
                  onPress={() => setPicked(new Set())}
                  accessibilityRole="button"
                  hitSlop={8}
                  style={styles.selectAction}
                >
                  <Text style={{ color: p.accent, fontWeight: "700" }}>{t("doneSelecting")}</Text>
                </Pressable>
              </View>
            )}
          </View>

          {folders.length > 0 && (
            <Card>
              {folders.map((f, i) => {
                const tint =
                  tintOf(itemStyles[f.id]?.color ?? "") ?? FOLDER_TINTS[i % FOLDER_TINTS.length]!;
                const emoji = itemStyles[f.id]?.icon;
                return (
                  <Appear key={f.id} index={i}>
                    {i > 0 && <Divider inset={64} />}
                    <Pressable
                      onPress={() => setPlace({ kind: "folder", id: f.id })}
                      accessibilityRole="button"
                      style={pressable(styles.folderRow)}
                    >
                      <View style={[styles.folderIcon, { backgroundColor: `${tint}33` }]}>
                        {emoji ? (
                          <Text style={{ fontSize: 19 }}>{emoji}</Text>
                        ) : (
                          <Icon name="folder" size={19} color={tint} />
                        )}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 15.5, fontWeight: "600" }} numberOfLines={1}>
                          {f.name}
                        </Text>
                        <Text style={{ fontSize: 12.5, color: p.textMuted }}>
                          {t("noteCount", { count: countNotes(f) })}
                        </Text>
                      </View>
                      <Icon name="chevron-right" size={18} color={p.textFaint} />
                    </Pressable>
                  </Appear>
                );
              })}
            </Card>
          )}
        </View>

        <View style={{ paddingHorizontal: 20, gap: 10 }}>
          {pairs.length > 0 && <SectionLabel>{t("pinned")}</SectionLabel>}
          {pairs.map((pair) => (
            <View key={pair[0]!.id} style={{ flexDirection: "row", gap: 10 }}>
              {pair.map((n) => (
                <NoteCard key={n.id} note={n} pick={pickOf(n.id)} />
              ))}
            </View>
          ))}

          {rest.length > 0 && (
            <View style={styles.listHead}>
              <View style={{ flex: 1 }}>
                <SectionLabel>
                  {pairs.length > 0 && sort === "updated" ? t("recent") : t("allNotes")}
                </SectionLabel>
              </View>
              <Pressable
                onPress={nextSort}
                accessibilityRole="button"
                accessibilityLabel={`${t("sortNotes")}: ${t(SORT_LABEL[sort])}`}
                hitSlop={8}
                style={styles.sort}
              >
                <Icon name="chevrons-down" size={14} color={p.textMuted} />
                <Text style={{ fontSize: 13, fontWeight: "600", color: p.textMuted }}>
                  {t(SORT_LABEL[sort])}
                </Text>
              </Pressable>
            </View>
          )}
          {rest.length > 0 && (
            <Card>
              {rest.slice(0, growing.rows).map((n, i) => (
                <Appear key={n.id} index={i}>
                  {i > 0 && <Divider inset={16} />}
                  <NoteRow note={n} pick={pickOf(n.id)} created={sort === "created"} />
                </Appear>
              ))}
            </Card>
          )}

          {notes.length === 0 && (
            <EmptyState
              icon="file-text"
              title={t("notesEmptyTitle")}
              hint={t("notesEmptyText")}
              action={
                <View style={{ gap: 10, alignItems: "stretch" }}>
                  <Button icon="edit-3" label={t("writeFirstNote")} onPress={newNote} />
                  <Button
                    variant="secondary"
                    icon="camera"
                    label={t("scanToNote")}
                    onPress={askScan}
                  />
                  <Button
                    variant="secondary"
                    icon="layout"
                    label={t("fromTemplate")}
                    onPress={() => router.push("/templates")}
                  />
                </View>
              }
            />
          )}
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  selectBar: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  listHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  sort: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 32 },
  selectAction: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  crumbs: { flexDirection: "row", alignItems: "center", gap: 6 },
  folderRow: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14 },
  folderIcon: {
    width: 36,
    height: 36,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
});
