/**
 * One note: its title above the P1 rich-text editor (a web view kept in step with the app's Yjs
 * document by DocHost, which saves to the local store). Move, tags, share and delete are in the ⋯
 * menu. A note shared with this account (P4) offers only "Leave this note": its folder, tags and
 * deletion are the owner's.
 */
import { randomUUID } from "expo-crypto";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { type ComponentRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Alert, Keyboard, Share, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../../src/ui/text";
import { WebView } from "react-native-webview";
import * as Y from "yjs";
import { MAX_MARKDOWN_CHARS } from "@note/shared";
import { FolderPicker } from "../../src/components/folder-picker";
import { PickerDialog } from "../../src/components/picker-dialog";
import { noteChoices } from "../../src/picker";
import { MenuSheet } from "../../src/components/menu-sheet";
import { StylePicker } from "../../src/components/style-picker";
import { TagEditor } from "../../src/components/tag-editor";
import { DocHost } from "../../src/doc-host";
import { EditorBridge } from "../../src/editor-bridge";
import { EDITOR_HTML } from "../../src/editor-html.generated";
import { errorKey } from "../../src/errors";
import { useStore, useStoreQuery, useT } from "../../src/store/provider";
import { saveStateKey } from "../../src/sync/banner";
import { SaveStateIcon } from "../../src/components/save-state-icon";
import { useSession, useSyncStatus } from "../../src/sync/provider";
import type { PresentUser } from "../../src/sync/live";
import { SharesClient } from "../../src/sync/shares";
import {
  CameraDeniedError,
  FileTooLargeError,
  imageDataUri,
  openFile,
  pickFile,
  pickImage,
} from "../../src/attachment-files";
import { AttachmentTooLargeError } from "../../src/store/attachments";
import { transcriptToMessage } from "../../src/dictation";
import { scanPhoto } from "../../src/scan-note";
import { scanMarkdown } from "../../src/scan";
import { useTasks } from "../../src/tasks/use-tasks";
import { useDocEmpty } from "../../src/doc-empty";
import { STARTERS, starterMarkdown, type StarterId } from "../../src/note-starters";
import { Chip } from "../../src/ui/kit";
import { plainText } from "../../src/note-text";
import { readAloud } from "../../src/voice/expo-voice";
import { useVoice } from "../../src/voice/use-voice";
import { useAi } from "../../src/sync/use-ai";
import { onRestore, restoreStored } from "../../src/versions";
import { useToast } from "../../src/ui/toast";
import { LockGate } from "../../src/components/lock-gate";
import { CursorBoard } from "../../src/cursors";
import { onWidgetEdit } from "../../src/widget-actions";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import * as Print from "expo-print";
import * as Sharing from "expo-sharing";
import { canLock, confirmOwner } from "../../src/biometrics";
import { NameDialog } from "../../src/components/name-dialog";
import { exportFileName, toHtml, toMarkdown } from "../../src/export";
import { stateOf } from "../../src/templates";
import { usePalette } from "../../src/ui/theme";
import { Icon } from "../../src/ui/icon";
import { useClock } from "../../src/tasks/use-tasks";
import { effectiveTasks } from "../../src/tasks/link";
import { taskBadges } from "../../src/tasks/badges";
import { tagSummary } from "../../src/tag-summary";

const TITLE_DEBOUNCE_MS = 400;

/** The note behind its lock (P11): a note locked on this phone opens after the owner confirms. */
const STARTER_LABEL = {
  meeting: "starterMeeting",
  checklist: "starterChecklist",
  journal: "starterJournal",
} as const satisfies Record<StarterId, string>;

export default function NoteScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <LockGate noteId={id}>
      <NoteEditorScreen />
    </LockGate>
  );
}

function NoteEditorScreen() {
  const {
    id,
    new: isNew,
    read,
    item,
  } = useLocalSearchParams<{ id: string; new?: string; read?: string; item?: string }>();
  const store = useStore();
  const { t, lang } = useT();
  const showToast = useToast();
  const navigation = useNavigation();
  // P7: dictation into the editor, and reading the note aloud.
  const voice = useVoice();
  const ai = useAi();
  const [reading, setReading] = useState<(() => void) | null>(null);
  const note = useStoreQuery((s) => s.getNote(id));
  const pinned = useStoreQuery((s) => s.isPinnedToWidget(id));
  const folderName = useStoreQuery((s) =>
    note?.folderId ? s.getFolder(note.folderId)?.name : undefined,
  );
  const [title, setTitle] = useState(note?.title ?? "");
  const [panel, setPanel] = useState<
    "menu" | "move" | "tags" | "template" | "nest" | "link" | "style" | null
  >(null);
  const prefs = useStoreQuery((s) => s.notePrefs(id));
  // Sub-pages: the notes above this one and the ones nested under it.
  const trail = useStoreQuery((s) => s.ancestorsOf(id));
  const subPages = useStoreQuery((s) => s.listChildNotes(id));
  const links = useStoreQuery((s) => s.noteLinks(id));
  const noteRef = useRef(note);
  noteRef.current = note;
  const [showLinks, setShowLinks] = useState(false);
  const noteStyle = useStoreQuery((s) => s.listStyles()[id]);
  // P5: the other people who have this note open right now.
  const [present, setPresent] = useState<PresentUser[]>([]);

  // The editor: web view <-> DocHost <-> local store.
  const webView = useRef<WebView<unknown>>(null);
  const bridge = useMemo(
    () => new EditorBridge({ inject: (script) => webView.current?.injectJavaScript(script) }),
    [],
  );
  const {
    state: sessionState,
    followNote,
    sendBodies,
    sendCursor,
    api,
    session,
    attachments,
    syncNow,
  } = useSession();
  const saveKey = saveStateKey(useSyncStatus());
  // the page behind the editor stays hidden until it says it is ready, so a blank white box never
  // shows in the dark theme (and it is shown anyway after a moment, whatever happens)
  const [editorReady, setEditorReady] = useState(false);
  // On a recent Android the window does not shrink for the keyboard, so the keyboard sits over the
  // bottom of the screen, formatting toolbar and all. Leave room for exactly the part it covers
  // (nothing when the window did shrink).
  const screenBox = useRef<ComponentRef<typeof View>>(null);
  const [covered, setCovered] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", (e) => {
      setTimeout(() => {
        screenBox.current?.measureInWindow((_x, y, _w, h) => {
          setCovered(Math.max(0, Math.round(y + h - e.endCoordinates.screenY)));
        });
      }, 60);
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => setCovered(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  useEffect(() => {
    const late = setTimeout(() => setEditorReady(true), 3000);
    const off = bridge.onMessage((m) => {
      if (m.type === "ready") setEditorReady(true);
    });
    return () => {
      clearTimeout(late);
      off();
    };
  }, [bridge]);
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
  const empty = useDocEmpty(host.doc);
  const { tasks: allTasks } = useTasks();
  const fromHere = allTasks.filter((x) => x.noteId === id && x.doneDay === null).length;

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
    // P11: the other people's cursors, shown in the editor; this editor's cursor goes out.
    const board = new CursorBoard();
    const showCursors = () => bridge.send({ type: "cursors", cursors: board.list() });
    const offCursor = bridge.onMessage((m) => {
      if (m.type === "cursor") sendCursor(id, m.cursor);
    });
    const expiry = setInterval(() => {
      if (board.expire(Date.now())) showCursors();
    }, 15_000);
    void (started.current ?? Promise.resolve()).then(() => {
      if (cancelled) return;
      stop = followNote(id, Y.encodeStateVector(host.doc), (update) => host.applyRemote(update), {
        onPresence: (users) => {
          setPresent(users);
          if (board.keepPresent(new Set(users.map((u) => u.userId)))) showCursors();
        },
        onCursor: (c) => {
          if (board.put(c, Date.now())) showCursors();
        },
        stateVector: () => Y.encodeStateVector(host.doc),
      });
      sendBodies(id);
    });
    return () => {
      cancelled = true;
      offCursor();
      clearInterval(expiry);
      sendCursor(id, null);
      stop?.();
      setPresent([]);
    };
  }, [sessionState, id, host, bridge, followNote, sendBodies, sendCursor]);

  // P7: what was said goes into the editor at the cursor, as typed text.
  const dictate = () =>
    voice.listen((text) => {
      const message = transcriptToMessage(text);
      if (message) bridge.send(message);
    });

  const startReading = () => {
    const text = [note?.title ?? "", plainText(host.doc)].filter((s) => s.trim()).join(". ");
    if (!text) return;
    const stop = readAloud(text, lang, () => setReading(null));
    setReading(() => stop);
  };
  // Opened by the voice command "read note …": read once the body is loaded.
  const readOnOpen = useRef(read === "1");
  useEffect(() => {
    if (!readOnOpen.current) return;
    const timer = setTimeout(() => {
      readOnOpen.current = false;
      startReading();
    }, 800);
    return () => clearTimeout(timer);
  });
  // Leaving the note stops reading.
  useEffect(() => () => reading?.(), [reading]);

  // P11: the "Recent" list remembers notes opened on this device.
  useEffect(() => {
    if (store.getNote(id)?.deletedAt === null) store.markOpened(id);
  }, [id, store]);

  // P12: a to-do checked on the home-screen widget while this note is open shows at once, and is
  // sent over the live socket: the sync loop leaves the open note's edits to the socket, and this
  // edit did not come through the editor, so nothing else would send it.
  useEffect(
    () =>
      onWidgetEdit((noteId, update) => {
        if (noteId !== id) return;
        host.applyStored(update);
        sendBodies(id);
      }),
    [id, host, sendBodies],
  );

  const open = useRef(true);
  useEffect(() => () => void (open.current = false), []);

  // P10: a version picked in the history screen replaces the text here, as one local edit.
  useEffect(
    () =>
      onRestore(id, (state) => {
        const before = host.restore(state);
        showToast({
          message: t("versionRestored"),
          ...(before
            ? {
                actionLabel: t("undo"),
                // after the note was left its editor is gone: undo on the stored text instead
                onAction: () =>
                  open.current ? host.restore(before) : restoreStored(store, id, before),
              }
            : {}),
        });
      }),
    [id, host],
  );

  // P6: the editor asks for the images it shows and for files to open (att:<id>).
  useEffect(
    () =>
      bridge.onMessage((m) => {
        if (m.type === "needAsset") {
          void attachments
            .localFile(id, m.id, { kind: "image", name: "" })
            .then((a) => (a.localUri ? imageDataUri(a.localUri) : ""))
            .catch(() => "")
            .then((uri) => bridge.send({ type: "asset", id: m.id, uri }));
        } else if (m.type === "scheduleItem") {
          const task = store.taskForItem(id, m.key);
          if (task) router.push(`/task/${task.id}`);
          else
            router.push({
              pathname: "/task/new",
              params: { noteId: id, key: m.key, text: m.text },
            });
        } else if (m.type === "openNoteLink") {
          // a [[Title]] in the text: open that note, or offer to make it
          const title = m.title.trim();
          // looked up in all the notes, not in the saved links: a link typed a moment ago counts too
          const target = store.noteIdByTitle(title, id);
          if (target) router.push(`/note/${target}`);
          else if (noteRef.current && !noteRef.current.shared)
            Alert.alert(t("createLinked", { title }), undefined, [
              { text: t("cancel"), style: "cancel" },
              {
                text: t("create"),
                onPress: () => {
                  const made = store.createNote({
                    title,
                    folderId: noteRef.current?.folderId ?? null,
                  });
                  router.push(`/note/${made.id}`);
                },
              },
            ]);
        } else if (m.type === "openAsset") {
          void attachments
            .localFile(id, m.id, { kind: "file", name: "" })
            .then((a) => (a.localUri ? openFile(a.localUri) : undefined))
            .catch(() => Alert.alert(t("attachmentUnavailable")));
        }
      }),
    [bridge, attachments, id, t, store],
  );

  // P14: the page follows the app's theme, and shows the time of checklist items that have a task.
  const p = usePalette();
  useEffect(() => {
    const send = () =>
      bridge.send({
        type: "theme",
        theme: {
          dark: p.dark,
          bg: p.bg,
          text: p.text,
          muted: p.textMuted,
          accent: p.accent,
          accentSoft: p.accentSoft,
          hairline: p.hairline,
          fill: p.fill,
          surface: p.surface,
          glass: p.glassTint,
        },
      });
    send();
    return bridge.onMessage((m) => m.type === "ready" && send());
  }, [bridge, p]);
  // The "/" menu speaks the app's language.
  const { lang: appLang } = useT();
  useEffect(() => {
    const send = () => bridge.send({ type: "locale", lang: appLang });
    send();
    return bridge.onMessage((m) => m.type === "ready" && send());
  }, [bridge, appLang]);
  // The [[ menu lists the other notes by title (sub-pages too: a link can point to one).
  const otherTitles = useStoreQuery((s) =>
    s
      .allNoteTitles()
      .filter((n) => n.id !== id)
      .map((n) => n.title.trim())
      .filter((x) => x !== "")
      .slice(0, 2000),
  );
  const titlesKey = otherTitles.join("\u0001");
  useEffect(() => {
    const send = () =>
      bridge.send({
        type: "noteTitles",
        titles: titlesKey === "" ? [] : titlesKey.split("\u0001"),
      });
    send();
    return bridge.onMessage((m) => m.type === "ready" && send());
  }, [bridge, titlesKey]);
  // "Image" in the / menu opens the same picker as the menu's Add image.
  const attachRef = useRef<(kind: "image" | "file", source?: "camera" | "library") => void>(
    () => undefined,
  );
  useEffect(
    () =>
      bridge.onMessage((m) => {
        if (m.type === "pickImage") attachRef.current("image", m.source);
      }),
    [bridge],
  );
  const { today, lang: taskLang } = useClock();
  const noteTasks = useStoreQuery((s) => effectiveTasks(s, s.tasksOfNote(id), today));
  useEffect(() => {
    const badges = taskBadges(t, taskLang, noteTasks, today);
    const send = () => bridge.send({ type: "taskBadges", badges });
    send();
    return bridge.onMessage((m) => m.type === "ready" && send());
  }, [bridge, noteTasks, today, taskLang, t]);

  // Opened from a task: show its checklist item.
  useEffect(() => {
    if (!item) return;
    const send = () => bridge.send({ type: "showItem", key: item });
    send();
    return bridge.onMessage((m) => m.type === "ready" && send());
  }, [bridge, item]);

  useLayoutEffect(() => {
    navigation.setOptions({
      title: note?.shared ? t("sharedWithYou") : (folderName ?? ""),
      headerRight: () => (
        <View style={styles.header}>
          <View style={{ paddingRight: 14 }}>
            <SaveStateIcon state={saveKey} />
          </View>
          <Pressable
            onPress={() => (voice.listening ? voice.stop() : dictate())}
            hitSlop={10}
            accessibilityLabel={t("dictate")}
            accessibilityState={{ busy: voice.listening }}
          >
            <Icon name="mic" size={22} color={voice.listening ? p.danger : p.text} />
          </Pressable>
          <Pressable
            onPress={() => setPanel("menu")}
            hitSlop={10}
            accessibilityLabel={t("more")}
            style={{ paddingLeft: 14 }}
          >
            <Icon name="more-horizontal" size={24} color={p.text} />
          </Pressable>
        </View>
      ),
    });
  });

  if (!note) return null;

  const addSubPage = () => {
    try {
      const child = store.createNote({ folderId: note.folderId });
      store.setParent(child.id, id);
      router.push(`/note/${child.id}?new=1`);
    } catch (e) {
      Alert.alert(t(errorKey(e)));
    }
  };
  /** Moves or nests the note; the message offers Undo, which puts it back where it was. */
  const relocate = (change: () => void) => {
    const folder = note?.folderId ?? null;
    const parent = store.parentOf(id);
    try {
      change();
    } catch (e) {
      Alert.alert(t(errorKey(e)));
      return;
    }
    showToast({
      message: t("noteMoved"),
      actionLabel: t("undo"),
      onAction: () => {
        try {
          store.moveNote(id, folder);
          store.setParent(id, parent);
        } catch (e) {
          Alert.alert(t(errorKey(e)));
        }
      },
    });
  };
  const nestUnder = (parentId: string | null) => relocate(() => store.setParent(id, parentId));

  const remove = () => {
    saveTitle();
    void host.flush().then(() => {
      try {
        store.deleteNote(id);
        router.back();
        showToast({
          message: t("noteDeleted"),
          actionLabel: t("undo"),
          onAction: () => store.restoreNote(id),
        });
      } catch (e) {
        Alert.alert(t(errorKey(e)));
      }
    });
  };

  const leave = () =>
    Alert.alert(t("confirmLeaveNote"), undefined, [
      { text: t("cancel"), style: "cancel" },
      {
        text: t("leaveNote"),
        style: "destructive",
        onPress: () =>
          void new SharesClient(api).remove(id, session.userId ?? "").then(
            () => {
              store.removeShared(id, false);
              router.back();
            },
            (e: unknown) => Alert.alert(t(errorKey(e))),
          ),
      },
    ]);

  // P6: keep the picked image or file, put a reference to it in the text, and sync.
  const attach = (kind: "image" | "file", source: "camera" | "library" = "library") => {
    const attachmentId = randomUUID();
    void (kind === "image" ? pickImage(attachmentId, source) : pickFile(attachmentId))
      .then((picked) => {
        if (!picked) return;
        store.addAttachment({ ...picked, id: attachmentId, noteId: id });
        bridge.send({
          type: "command",
          command:
            picked.kind === "image"
              ? { name: "insertImage", uri: `att:${attachmentId}` }
              : {
                  name: "insertFile",
                  id: attachmentId,
                  label: `${picked.name} (${sizeLabel(picked.size)})`,
                },
        });
        void syncNow().catch(() => undefined);
      })
      .catch((e: unknown) =>
        Alert.alert(
          t(
            e instanceof FileTooLargeError || e instanceof AttachmentTooLargeError
              ? "attachmentTooLarge"
              : e instanceof CameraDeniedError
                ? "cameraDenied"
                : errorKey(e),
          ),
        ),
      );
  };
  attachRef.current = attach;
  // P8: a summary of this note by the AI service (plain text in a dialog).
  const summarize = () => {
    if ((note?.version ?? 0) === 0) {
      Alert.alert(t("aiNeedsSync"));
      return;
    }
    void ai
      .run(() => ai.client.summary(id))
      .then((answer) => {
        if (answer)
          Alert.alert(
            t("aiSummary"),
            answer.truncated ? `${answer.answer}\n\n${t("aiTruncated")}` : answer.answer,
          );
      });
  };
  // Chat limited to this note (the server reads only this one, so it must be on the server).
  const showRelated = () => router.push({ pathname: "/note/related/[id]", params: { id } });

  const askAbout = () => {
    if ((note?.version ?? 0) === 0) {
      Alert.alert(t("aiNeedsSync"));
      return;
    }
    router.push({ pathname: "/ask", params: { note: id } });
  };
  const voiceActions = reading
    ? [{ label: t("stopReading"), icon: "volume-x" as const, onPress: () => reading() }]
    : [{ label: t("readAloud"), icon: "volume-2" as const, onPress: startReading }];
  const historyActions =
    sessionState === "signed_in" && (note?.version ?? 0) > 0
      ? [
          {
            label: t("comments"),
            icon: "message-circle" as const,
            onPress: () => router.push(`/note/comments/${id}`),
          },
          {
            label: t("versionHistory"),
            icon: "clock" as const,
            onPress: () => router.push(`/note/history/${id}`),
          },
        ]
      : [];
  // P11: lock on this phone (asks the phone's own lock first, both ways).
  const toggleLock = async () => {
    if (!prefs.locked && !(await canLock())) {
      Alert.alert(t("lockUnavailable"));
      return;
    }
    if (await confirmOwner(prefs.locked ? t("unlockNote") : t("lockNote"), t("cancel"))) {
      store.setLocked(id, !prefs.locked);
    }
  };
  // P11: share the text (Zalo, Messenger, mail…) or a PDF through the phone's share sheet.
  const shareText = () => {
    const md = toMarkdown(host.doc, note?.title ?? "");
    void Share.share({ message: md, title: note?.title || t("untitled") }).catch(() => undefined);
  };
  const sharePdf = async () => {
    try {
      const html = toHtml(host.doc, note?.title ?? "");
      const printed = await Print.printToFileAsync({ html });
      const target = `${FileSystem.cacheDirectory ?? ""}${exportFileName(note?.title ?? "", "note")}.pdf`;
      await FileSystem.deleteAsync(target, { idempotent: true });
      await FileSystem.moveAsync({ from: printed.uri, to: target });
      await Sharing.shareAsync(target, { mimeType: "application/pdf", UTI: "com.adobe.pdf" });
    } catch {
      Alert.alert(t("somethingWentWrong"));
    }
  };
  const pinAction = {
    label: prefs.pinned ? t("unpinNote") : t("pinNote"),
    icon: "bookmark" as const,
    onPress: () => store.setPinned(id, !prefs.pinned),
  };
  const lockAction = {
    label: prefs.locked ? t("unlockNoteAction") : t("lockNoteAction"),
    icon: (prefs.locked ? "unlock" : "lock") as "unlock" | "lock",
    onPress: () => void toggleLock(),
  };
  const taskAction = {
    label: t("taskForNote"),
    icon: "check-circle" as const,
    onPress: () =>
      router.push({ pathname: "/task/new", params: { noteId: id, text: note?.title ?? "" } }),
  };
  const widgetAction = {
    label: pinned ? t("hideFromWidget") : t("showOnWidget"),
    icon: "smartphone" as const,
    onPress: () => store.pinToWidget(id, !pinned),
  };
  // Markdown file (.md, .txt) into the note at the cursor, as headings, lists, checklists and code.
  const importMarkdown = async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ["text/markdown", "text/plain", "text/x-markdown"],
        copyToCacheDirectory: true,
      });
      const file = picked.canceled ? undefined : picked.assets[0];
      if (!file) return;
      const text = await FileSystem.readAsStringAsync(file.uri);
      if (text.length > MAX_MARKDOWN_CHARS) {
        Alert.alert(t("markdownTooLarge"));
        return;
      }
      bridge.send({ type: "command", command: { name: "insertMarkdown", markdown: text } });
    } catch {
      Alert.alert(t("somethingWentWrong"));
    }
  };
  // A photo read on the phone: its text goes into this note at the cursor, the photo under it.
  const scanInto = (source: "camera" | "library") => {
    void scanPhoto(source)
      .then((s) => {
        if (!s) return;
        store.addAttachment({ ...s.picked, id: s.id, noteId: id });
        store.setOcrText(id, s.id, s.text);
        if (s.text.trim() === "") showToast({ message: t("scanNoText") });
        else
          bridge.send({
            type: "command",
            command: { name: "insertMarkdown", markdown: scanMarkdown(s.blocks) },
          });
        bridge.send({ type: "command", command: { name: "insertImage", uri: `att:${s.id}` } });
        void syncNow().catch(() => undefined);
      })
      .catch((e: unknown) =>
        Alert.alert(t(e instanceof CameraDeniedError ? "cameraDenied" : errorKey(e))),
      );
  };
  const attachActions = [
    { label: t("addImage"), icon: "image" as const, onPress: () => attach("image") },
    { label: t("takePhoto"), icon: "camera" as const, onPress: () => attach("image", "camera") },
    { label: t("attachFile"), icon: "paperclip" as const, onPress: () => attach("file") },
    {
      label: t("scanIntoNote"),
      icon: "camera" as const,
      onPress: () =>
        Alert.alert(t("scanIntoNote"), undefined, [
          { text: t("takePhoto"), onPress: () => scanInto("camera") },
          { text: t("scanFromLibrary"), onPress: () => scanInto("library") },
          { text: t("cancel"), style: "cancel" },
        ]),
    },
  ];
  const exportActions = [
    ...(!note.shared && sessionState === "signed_in"
      ? [
          {
            label: t("share"),
            icon: "users" as const,
            onPress: () => router.push(`/note/share/${id}`),
          },
        ]
      : []),
    { label: t("shareText"), icon: "share" as const, onPress: shareText },
    { label: t("sharePdf"), icon: "file-text" as const, onPress: () => void sharePdf() },
    { label: t("importMarkdown"), icon: "download" as const, onPress: () => void importMarkdown() },
  ];
  const quick = [pinAction, lockAction, taskAction, widgetAction];
  const sections = note.shared
    ? [
        { title: t("menuGroupShare"), actions: exportActions },
        { title: t("menuGroupInsert"), actions: attachActions },
        {
          title: t("menuGroupAi"),
          actions: [
            ...voiceActions,
            { label: t("aiSummary"), icon: "zap" as const, onPress: summarize },
            { label: t("chatAboutThis"), icon: "star" as const, onPress: askAbout },
            { label: t("relatedNotes"), icon: "link" as const, onPress: showRelated },
          ],
        },
        { title: t("menuGroupHistory"), actions: historyActions },
        {
          title: t("menuGroupDanger"),
          actions: [
            { label: t("leaveNote"), icon: "log-out" as const, onPress: leave, destructive: true },
          ],
        },
      ]
    : [
        {
          title: t("menuGroupNote"),
          actions: [
            { label: t("moveTo"), icon: "folder" as const, onPress: () => setPanel("move") },
            {
              label: t("addSubPage"),
              icon: "plus-square" as const,
              onPress: addSubPage,
            },
            {
              label: t("nestUnder"),
              icon: "corner-down-right" as const,
              onPress: () => setPanel("nest"),
            },
            { label: t("styleMenu"), icon: "droplet" as const, onPress: () => setPanel("style") },
            {
              label: t("linkToNote"),
              icon: "link" as const,
              onPress: () => setPanel("link"),
            },
            ...(trail.length > 0
              ? [
                  {
                    label: t("makeTopLevel"),
                    icon: "arrow-up-left" as const,
                    onPress: () => nestUnder(null),
                  },
                ]
              : []),
            { label: t("editTags"), icon: "hash" as const, onPress: () => setPanel("tags") },
            {
              label: t("saveAsTemplate"),
              icon: "copy" as const,
              onPress: () => setPanel("template"),
            },
          ],
        },
        { title: t("menuGroupShare"), actions: exportActions },
        { title: t("menuGroupInsert"), actions: attachActions },
        {
          title: t("menuGroupAi"),
          actions: [
            ...voiceActions,
            { label: t("aiSummary"), icon: "zap" as const, onPress: summarize },
            { label: t("chatAboutThis"), icon: "star" as const, onPress: askAbout },
            { label: t("relatedNotes"), icon: "link" as const, onPress: showRelated },
          ],
        },
        { title: t("menuGroupHistory"), actions: historyActions },
        {
          title: t("menuGroupDanger"),
          actions: [
            { label: t("delete"), icon: "trash-2" as const, onPress: remove, destructive: true },
          ],
        },
      ];

  return (
    <View
      ref={screenBox}
      style={[styles.screen, { backgroundColor: p.bg, paddingBottom: covered }]}
    >
      {trail.length > 0 && (
        <View style={styles.crumbs}>
          {trail.map((a) => (
            <Pressable
              key={a.id}
              onPress={() => router.push(`/note/${a.id}`)}
              style={styles.crumb}
              hitSlop={6}
            >
              <Text style={{ fontSize: 13, color: p.textMuted }} numberOfLines={1}>
                {a.title.trim() || t("emptyNote")}
              </Text>
              <Icon name="chevron-right" size={13} color={p.textFaint} />
            </Pressable>
          ))}
        </View>
      )}
      <TextInput
        style={[styles.title, { color: p.text }]}
        value={title}
        onChangeText={(v) => {
          // one title: a line break from the keyboard ends the title instead of adding a line
          const clean = v.replace(/\n/g, "");
          setTitle(clean);
          pendingTitle.current = clean;
        }}
        onBlur={saveTitle}
        placeholder={t("titlePlaceholder")}
        placeholderTextColor={p.textFaint}
        maxLength={500}
        autoFocus={isNew === "1"}
        multiline
        submitBehavior="blurAndSubmit"
        returnKeyType="next"
      />
      {(note.tags.length > 0 || others(present, session.userId).length > 0) && (
        <View style={styles.meta}>
          {note.tags.length > 0 && (
            <Pressable onPress={() => setPanel("tags")} disabled={note.shared} hitSlop={6}>
              <Text
                style={[styles.metaText, { color: p.accent, fontWeight: "600" }]}
                numberOfLines={1}
              >
                {tagSummary(note.tags)}
              </Text>
            </Pressable>
          )}
          {others(present, session.userId).length > 0 && (
            <Text
              style={[styles.metaText, { color: p.success }]}
              numberOfLines={1}
              accessibilityLiveRegion="polite"
            >
              {t("alsoHere", { names: others(present, session.userId).join(", ") })}
            </Text>
          )}
        </View>
      )}
      {(links.outgoing.length > 0 ||
        links.backlinks.length > 0 ||
        subPages.length > 0 ||
        !note.shared) && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.chipsScroll}
          contentContainerStyle={styles.subPages}
        >
          {subPages.map((c) => (
            <Pressable
              key={c.id}
              onPress={() => router.push(`/note/${c.id}`)}
              accessibilityRole="button"
              style={[styles.subChip, { backgroundColor: p.accentSoft }]}
            >
              <Icon name="file-text" size={14} color={p.accent} />
              <Text style={{ fontSize: 13.5, fontWeight: "600" }} numberOfLines={1}>
                {c.title.trim() || t("emptyNote")}
              </Text>
              {c.childCount > 0 && (
                <Text style={{ fontSize: 12, color: p.textMuted }}>{c.childCount}</Text>
              )}
            </Pressable>
          ))}
          {!note.shared && (
            <Pressable
              onPress={addSubPage}
              accessibilityRole="button"
              accessibilityLabel={t("addSubPage")}
              hitSlop={6}
              style={styles.addSub}
            >
              <Icon name="plus" size={15} color={p.textMuted} />
              <Text style={{ fontSize: 13.5, color: p.textMuted }}>{t("addSubPage")}</Text>
            </Pressable>
          )}
          {(links.outgoing.length > 0 || links.backlinks.length > 0) && (
            <Pressable
              onPress={() => setShowLinks((v) => !v)}
              accessibilityRole="button"
              accessibilityState={{ expanded: showLinks }}
              hitSlop={6}
              style={styles.addSub}
            >
              <Icon name="link" size={14} color={p.textMuted} />
              <Text style={{ fontSize: 13.5, color: p.textMuted }}>
                {t("linksSummary", { out: links.outgoing.length, back: links.backlinks.length })}
              </Text>
              <Icon
                name={showLinks ? "chevron-up" : "chevron-down"}
                size={14}
                color={p.textMuted}
              />
            </Pressable>
          )}
        </ScrollView>
      )}
      {showLinks && (links.outgoing.length > 0 || links.backlinks.length > 0) && (
        <View style={[styles.linksBox, { backgroundColor: p.surface }]}>
          {links.outgoing.map((l) => (
            <Pressable
              key={`o${l.title}`}
              disabled={l.id === null}
              onPress={() => l.id && router.push(`/note/${l.id}`)}
              accessibilityRole="button"
              style={[
                styles.subChip,
                l.id ? { backgroundColor: p.fill } : { borderWidth: 1, borderColor: p.border },
              ]}
            >
              <Icon name="link" size={14} color={l.id ? p.accent : p.textMuted} />
              <Text style={{ fontSize: 13.5, fontWeight: "600" }} numberOfLines={1}>
                {l.title}
              </Text>
            </Pressable>
          ))}
          {links.backlinks.map((b) => (
            <Pressable
              key={`b${b.id}`}
              onPress={() => router.push(`/note/${b.id}`)}
              accessibilityRole="button"
              style={[styles.subChip, { backgroundColor: p.fill }]}
            >
              <Icon name="corner-up-left" size={14} color={p.textMuted} />
              <Text style={{ fontSize: 13.5 }} numberOfLines={1}>
                {t("mentionedIn")}: {b.title.trim() || t("emptyNote")}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {voice.listening && (
        <View style={[styles.listening, { backgroundColor: p.accentSoft }]}>
          <Icon name="mic" size={16} color={p.danger} />
          <Text
            style={{ flex: 1, fontSize: 14 }}
            numberOfLines={2}
            accessibilityLiveRegion="polite"
          >
            {voice.heard || t("listening")}
          </Text>
        </View>
      )}
      <View style={[styles.rule, { backgroundColor: p.hairline }]} />
      {fromHere > 0 && (
        <Pressable
          onPress={() => router.navigate("/")}
          accessibilityRole="link"
          style={[styles.noteTasks, { backgroundColor: p.accentSoft }]}
        >
          <Icon name="check-circle" size={16} color={p.accent} />
          <Text style={{ fontSize: 13.5, fontWeight: "600" }}>
            {t("noteTasksBanner", { n: fromHere })}
          </Text>
        </Pressable>
      )}
      {empty && (
        <View style={[styles.emptyHint, { borderColor: p.pink }]} accessibilityLiveRegion="polite">
          <Text style={{ fontWeight: "700" }}>{t("emptyNoteHint")}</Text>
          <Text style={{ fontSize: 13, color: p.textSoft }}>{t("emptyNoteBlocks")}</Text>
          <Text style={{ fontSize: 13, color: p.textSoft }}>{t("emptyNoteLink")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
            {STARTERS.map((id) => (
              <Chip
                key={id}
                label={t(STARTER_LABEL[id])}
                onPress={() =>
                  bridge.send({
                    type: "command",
                    command: { name: "insertMarkdown", markdown: starterMarkdown(id, lang) },
                  })
                }
              />
            ))}
          </View>
        </View>
      )}
      <WebView
        ref={webView}
        style={[styles.editor, { backgroundColor: p.bg, opacity: editorReady ? 1 : 0 }]}
        containerStyle={{ backgroundColor: p.bg }}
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
        title={note.title || t("untitled")}
        actions={[]}
        quick={note.shared ? [pinAction] : quick}
        sections={sections}
      />
      {panel === "move" && (
        <FolderPicker
          visible
          title={t("moveTo")}
          onPick={(folderId) => {
            relocate(() => store.moveNote(id, folderId));
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "link" && (
        <PickerDialog
          title={t("linkToNote")}
          onClose={() => setPanel((cur) => (cur === "link" ? null : cur))}
          choices={(query) =>
            noteChoices(store, id, query, 15)
              .filter((n) => n.title !== "")
              .map((n) => ({ id: n.id, label: n.title }))
          }
          onPick={(noteId) =>
            bridge.send({
              type: "command",
              command: { name: "insertText", text: `[[${store.getNote(noteId)?.title.trim()}]]` },
            })
          }
        />
      )}
      {panel === "nest" && (
        <PickerDialog
          title={t("nestUnder")}
          onClose={() => setPanel((cur) => (cur === "nest" ? null : cur))}
          choices={(query) =>
            noteChoices(store, id, query, 15).map((n) => ({
              id: n.id,
              label: n.title || t("emptyNote"),
            }))
          }
          onPick={nestUnder}
        />
      )}
      {panel === "style" && (
        <StylePicker
          title={t("styleMenu")}
          initial={noteStyle}
          onSave={(st) => store.setStyle(id, st)}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "tags" && <TagEditor visible noteId={id} onClose={() => setPanel(null)} />}
      {panel === "template" && (
        <NameDialog
          visible
          title={t("saveAsTemplate")}
          initial={note.title}
          onSubmit={(name) => {
            store.saveTemplate(name, stateOf([Y.encodeStateAsUpdate(host.doc)]));
            setPanel(null);
          }}
          onClose={() => setPanel(null)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  noteTasks: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 16,
    marginTop: 10,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 12,
  },
  emptyHint: {
    marginHorizontal: 16,
    marginTop: 10,
    padding: 12,
    gap: 2,
    borderRadius: 14,
    borderWidth: 1.5,
    borderStyle: "dashed",
  },
  screen: { flex: 1 },
  crumbs: {
    flexDirection: "row",
    flexWrap: "wrap",
    paddingHorizontal: 22,
    paddingTop: 6,
  },
  crumb: { flexDirection: "row", alignItems: "center", gap: 4, marginRight: 4, maxWidth: 160 },
  title: {
    fontSize: 32,
    lineHeight: 38,
    fontWeight: "700",
    letterSpacing: -0.7,
    paddingHorizontal: 22,
    paddingTop: 10,
    paddingBottom: 4,
  },
  // what is true of the note, in one quiet line: saved, tags, who else is here
  meta: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 14,
    rowGap: 2,
    paddingHorizontal: 22,
    paddingBottom: 8,
  },
  metaText: { fontSize: 12.5 },
  chipsScroll: { flexGrow: 0 },
  subPages: { paddingHorizontal: 22, paddingBottom: 10, gap: 8, alignItems: "center" },
  subChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 17,
    maxWidth: 220,
  },
  // adding a page is a quiet action, not a chip: it should not be the loudest thing on the screen
  addSub: { flexDirection: "row", alignItems: "center", gap: 5, height: 34 },
  linksBox: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginHorizontal: 22,
    marginBottom: 10,
    padding: 10,
    borderRadius: 14,
  },
  listening: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginHorizontal: 22,
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
  },
  rule: { height: StyleSheet.hairlineWidth, marginHorizontal: 22, marginBottom: 2 },
  editor: { flex: 1 },
  more: { fontSize: 22, paddingHorizontal: 8 },
  header: { flexDirection: "row", alignItems: "center" },
  live: { color: "#c62828" },
});

/** The names of the other people present (not this account), by email. */
function others(present: PresentUser[], me: string | null): string[] {
  return present.filter((u) => u.userId !== me).map((u) => u.email || u.userId.slice(0, 8));
}

/** A file size for a chip: "820 KB", "3.4 MB". */
function sizeLabel(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
