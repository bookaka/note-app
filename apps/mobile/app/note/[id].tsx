/**
 * One note: its title above the P1 rich-text editor (a web view kept in step with the app's Yjs
 * document by DocHost, which saves to the local store). Move, tags and delete are in the ⋯ menu.
 */
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { WebView } from "react-native-webview";
import * as Y from "yjs";
import { FolderPicker } from "../../src/components/folder-picker";
import { MenuSheet } from "../../src/components/menu-sheet";
import { TagEditor } from "../../src/components/tag-editor";
import { DocHost } from "../../src/doc-host";
import { EditorBridge } from "../../src/editor-bridge";
import { EDITOR_HTML } from "../../src/editor-html.generated";
import { errorKey } from "../../src/errors";
import { useStore, useStoreQuery, useT } from "../../src/store/provider";
import { useSession } from "../../src/sync/provider";

const TITLE_DEBOUNCE_MS = 400;

export default function NoteScreen() {
  const { id, new: isNew } = useLocalSearchParams<{ id: string; new?: string }>();
  const store = useStore();
  const { t } = useT();
  const navigation = useNavigation();
  const note = useStoreQuery((s) => s.getNote(id));
  const folderName = useStoreQuery((s) =>
    note?.folderId ? s.getFolder(note.folderId)?.name : undefined,
  );
  const [title, setTitle] = useState(note?.title ?? "");
  const [panel, setPanel] = useState<"menu" | "move" | "tags" | null>(null);

  // The editor: web view <-> DocHost <-> local store.
  const webView = useRef<WebView<unknown>>(null);
  const bridge = useMemo(
    () => new EditorBridge({ inject: (script) => webView.current?.injectJavaScript(script) }),
    [],
  );
  const { state: sessionState, followNote, sendBodies } = useSession();
  const host = useMemo(
    () =>
      new DocHost({
        bridge,
        persistence: {
          load: () => store.loadBody(id),
          append: (update, text) => {
            store.appendBody(id, update, text);
            sendBodies(id); // over the live socket while this note is open
          },
          storeRemote: (update) => store.storeRemoteBody(id, update),
        },
      }),
    [bridge, store, id, sendBodies],
  );

  // Title: saved shortly after typing stops, and when leaving.
  const pendingTitle = useRef<string | null>(null);
  const saveTitle = () => {
    const value = pendingTitle.current;
    pendingTitle.current = null;
    if (value === null || store.getNote(id)?.deletedAt !== null) return;
    try {
      store.updateNote(id, { title: value });
    } catch (e) {
      Alert.alert(t(errorKey(e)));
    }
  };
  // Restarts only when the title changes (body saves re-render the screen too).
  useEffect(() => {
    if (pendingTitle.current === null) return;
    const timer = setTimeout(saveTitle, TITLE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [title]);

  // Only a note made by ＋ is discarded when left empty; an existing note the user emptied stays.
  const discardWhenEmpty = isNew === "1";
  const started = useRef<Promise<void> | null>(null); // the stored body has loaded
  useEffect(() => {
    started.current = host.start();
    return () => {
      saveTitle();
      void host.stop().then(() => {
        if (discardWhenEmpty) store.discardIfEmpty(id);
      });
    };
  }, [host, discardWhenEmpty]);

  // While signed in, the open note follows the live socket: other devices' edits show at once.
  useEffect(() => {
    if (sessionState !== "signed_in") return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void (started.current ?? Promise.resolve()).then(() => {
      if (cancelled) return;
      stop = followNote(id, Y.encodeStateVector(host.doc), (update) => host.applyRemote(update));
      sendBodies(id);
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [sessionState, id, host, followNote, sendBodies]);

  useLayoutEffect(() => {
    navigation.setOptions({
      title: folderName ?? "",
      headerRight: () => (
        <Pressable onPress={() => setPanel("menu")} hitSlop={10} accessibilityLabel="⋯">
          <Text style={styles.more}>⋯</Text>
        </Pressable>
      ),
    });
  }, [navigation, folderName]);

  if (!note) return null;

  const remove = () => {
    saveTitle();
    void host.flush().then(() => {
      try {
        store.deleteNote(id);
        router.back();
      } catch (e) {
        Alert.alert(t(errorKey(e)));
      }
    });
  };

  return (
    <View style={styles.screen}>
      <TextInput
        style={styles.title}
        value={title}
        onChangeText={(v) => {
          setTitle(v);
          pendingTitle.current = v;
        }}
        onBlur={saveTitle}
        placeholder={t("titlePlaceholder")}
        maxLength={500}
        autoFocus={isNew === "1"}
        returnKeyType="next"
      />
      {note.tags.length > 0 && (
        <Pressable onPress={() => setPanel("tags")}>
          <Text style={styles.tags} numberOfLines={1}>
            {note.tags.map((tag) => `#${tag}`).join("  ")}
          </Text>
        </Pressable>
      )}
      <WebView
        ref={webView}
        style={styles.editor}
        originWhitelist={["*"]}
        source={{ html: EDITOR_HTML }}
        onMessage={(event) => bridge.handleRawMessage(event.nativeEvent.data)}
        onLoadEnd={() =>
          webView.current?.injectJavaScript("window.__announce && window.__announce(); true;")
        }
        keyboardDisplayRequiresUserAction={false}
        hideKeyboardAccessoryView
      />
      <MenuSheet
        visible={panel === "menu"}
        onClose={() => setPanel((p) => (p === "menu" ? null : p))}
        actions={[
          { label: t("moveTo"), onPress: () => setPanel("move") },
          { label: t("editTags"), onPress: () => setPanel("tags") },
          { label: t("delete"), onPress: remove, destructive: true },
        ]}
      />
      {panel === "move" && (
        <FolderPicker
          visible
          title={t("moveTo")}
          onPick={(folderId) => {
            try {
              store.moveNote(id, folderId);
            } catch (e) {
              Alert.alert(t(errorKey(e)));
            }
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "tags" && <TagEditor visible noteId={id} onClose={() => setPanel(null)} />}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  title: {
    fontSize: 22,
    fontWeight: "600",
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 4,
  },
  tags: { paddingHorizontal: 16, paddingBottom: 4, opacity: 0.6 },
  editor: { flex: 1 },
  more: { fontSize: 22, paddingHorizontal: 8 },
});
