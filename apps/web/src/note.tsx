/** One note: title, trail, sub-pages, the editor and an actions sheet. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { DocHost } from "../../mobile/src/doc-host";
import { errorKey } from "../../mobile/src/errors";
import { exportFileName, toHtml, toMarkdown } from "../../mobile/src/export";
import { translate } from "../../mobile/src/i18n";
import { folderChoices, noteChoices } from "../../mobile/src/picker";
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import { MAX_MARKDOWN_CHARS } from "@note/shared";
import { CursorBoard } from "../../mobile/src/cursors";
import type { PresentUser } from "../../mobile/src/sync/live";
import { saveStateKey } from "../../mobile/src/sync/banner";
import { useSteady } from "../../mobile/src/ui/use-steady";
import { ask } from "./confirm";
import { TAGS_SHOWN } from "../../mobile/src/tag-summary";
import { transcriptToMessage } from "../../mobile/src/dictation";
import { taskBadges } from "../../mobile/src/tasks/badges";
import type { Task } from "../../mobile/src/tasks/model";
import { useTasks } from "../../mobile/src/tasks/use-tasks";
import { useDocEmpty } from "../../mobile/src/doc-empty";
import { STARTERS, starterMarkdown, type StarterId } from "../../mobile/src/note-starters";
import { plainText } from "../../mobile/src/note-text";
import { restoreStored } from "../../mobile/src/versions";
import { stateOf } from "../../mobile/src/templates";
import { AttachmentTooLargeError } from "../../mobile/src/store/attachments";
import { useEditorHtml } from "./editor-html";
import { tileStyle } from "./notes";
import { FileTooLargeError, imageDataUri, keepFile, keepImage, openFile } from "./files";
import { AiPanel, CommentsPanel, HistoryPanel, SharePanel } from "./panels";
import { canDictate, canRead, dictate, readAloud } from "./speech";
import { FrameBridge } from "./frame-bridge";
import { useSession, useSyncStatus } from "./sync";
import { leaveNote, openNewNote } from "./new-note";
import { StylePicker } from "./style-picker";
import { download, Icon, NameSheet, Sheet, go } from "./ui";
import { PickerSheet } from "./picker";
import { TaskSheet } from "./task-sheet";
import { showToast } from "./toast";

const STARTER_LABEL = {
  meeting: "starterMeeting",
  checklist: "starterChecklist",
  journal: "starterJournal",
} as const satisfies Record<StarterId, string>;

export function NotePage({ id, item }: { id: string; item?: string }) {
  const { t, lang } = useT();
  const store = useStore();
  const { state, followNote, sendBodies, sendCursor, attachments, syncNow, session } = useSession();
  const [present, setPresent] = useState<PresentUser[]>([]);
  const [allTags, setAllTags] = useState(false);
  // a quick send does not blink: the spinner shows only when sending lasts a moment
  const saveKey = useSteady(saveStateKey(useSyncStatus()), (k) => k === "noteSending", 700);
  const open = useRef(true);
  useEffect(() => () => void (open.current = false), []);
  const note = useStoreQuery((s) => s.getNote(id));
  const prefs = useStoreQuery((s) => s.notePrefs(id));
  const trail = useStoreQuery((s) => s.ancestorsOf(id));
  const folder = useStoreQuery((s) => {
    const f = s.getNote(id)?.folderId;
    return f ? s.getFolder(f) : undefined;
  });
  /** One step back: the parent note, else its folder, else all the notes. */
  const parentNote = trail[trail.length - 1];
  const backHref = parentNote
    ? `#/note/${parentNote.id}`
    : folder
      ? `#/notes/${folder.id}`
      : "#/notes";
  const subPages = useStoreQuery((s) => s.listChildNotes(id));
  const folderTree = useStoreQuery((s) => s.folderTree());
  const links = useStoreQuery((s) => s.noteLinks(id));
  const [showLinks, setShowLinks] = useState(false);
  const noteRef = useRef(note);
  noteRef.current = note;
  const noteStyle = useStoreQuery((s) => s.listStyles()[id]);
  const [title, setTitle] = useState(note?.title ?? "");
  /** What was typed and is not saved yet. */
  const pendingTitle = useRef<string | null>(null);
  const saveTitle = () => {
    const value = pendingTitle.current;
    pendingTitle.current = null;
    if (value === null || store.getNote(id)?.deletedAt !== null) return;
    try {
      store.updateNote(id, { title: value });
    } catch (e) {
      showToast(translate(lang, errorKey(e)));
    }
  };
  // the title wraps onto more lines instead of being cut off at the edge of a phone
  const titleBox = useRef<HTMLTextAreaElement>(null);
  const fitTitle = () => {
    const el = titleBox.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  useLayoutEffect(fitTitle, [title]);
  useEffect(() => {
    window.addEventListener("resize", fitTitle);
    return () => window.removeEventListener("resize", fitTitle);
  }, []);
  const [panel, setPanel] = useState<
    | "menu"
    | "tags"
    | "move"
    | "nest"
    | "share"
    | "comments"
    | "history"
    | "ai"
    | "template"
    | "link"
    | "read"
    | "style"
    | null
  >(null);
  const [reading, setReading] = useState<(() => void) | null>(null);
  const [listening, setListening] = useState<(() => void) | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const attachRef = useRef<(kind: "image" | "file", file: File | undefined) => void>(
    () => undefined,
  );
  const [zoom, setZoom] = useState<string | null>(null);
  /** The checklist item whose clock was pressed, and its task if it has one. */
  const [timing, setTiming] = useState<{ key: string; text: string; task?: Task } | null>(null);
  const anyInput = useRef<HTMLInputElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const editorHtml = useEditorHtml();
  const bridge = useMemo(() => new FrameBridge(), []);
  const host = useMemo(
    () =>
      new DocHost({
        bridge,
        persistence: {
          load: () => store.loadBody(id),
          append: (update, text) => {
            store.appendBody(id, update, text);
            sendBodies(id);
          },
          storeRemote: (update) => store.storeRemoteBody(id, update),
        },
      }),
    [bridge, store, id, sendBodies],
  );
  const empty = useDocEmpty(host.doc);
  const { tasks: allTasks, today } = useTasks();
  const fromHere = allTasks.filter((x) => x.noteId === id && x.doneDay === null).length;
  useEffect(() => {
    bridge.attach(frame.current);
    void host.start();
    store.markOpened(id);
    return () => {
      saveTitle();
      void host.stop().then(() => leaveNote(store, id, host.doc));
      bridge.attach(null);
    };
  }, [bridge, host, store, id]);
  // The page's colours and language reach the editor.
  const themeSetting = useStoreQuery((s) => s.getSetting("theme"));
  useEffect(() => {
    const send = () => {
      const css = getComputedStyle(document.documentElement);
      const v = (name: string) => css.getPropertyValue(name).trim();
      const dark = v("--scheme") === "dark";
      bridge.send({
        type: "theme",
        theme: {
          dark,
          bg: v("--surface"),
          text: v("--text"),
          muted: v("--muted"),
          accent: v("--accent"),
          accentSoft: v("--accent-soft"),
          hairline: v("--hair"),
          fill: v("--fill"),
          surface: v("--surface"),
          glass: v("--surface"),
        },
      } as never);
      bridge.send({ type: "locale", lang } as never);
    };
    const off = bridge.onMessage((m) => m.type === "ready" && send());
    send();
    return off;
  }, [bridge, lang, themeSetting]);
  // The time of each checklist item that has a task.
  useEffect(() => {
    const badges = taskBadges(
      t,
      lang,
      allTasks.filter((x) => x.noteId === id),
      today,
    );
    const send = () => bridge.send({ type: "taskBadges", badges });
    send();
    return bridge.onMessage((m) => m.type === "ready" && send());
  }, [bridge, allTasks, id, today, lang, t]);
  // Opened from a task: show its checklist item.
  useEffect(() => {
    if (!item) return;
    const send = () => bridge.send({ type: "showItem", key: item } as never);
    send();
    return bridge.onMessage((m) => m.type === "ready" && send());
  }, [bridge, item]);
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
      } as never);
    send();
    return bridge.onMessage((m) => m.type === "ready" && send());
  }, [bridge, titlesKey]);
  // The editor asks for the images it shows and for files to open (att:<id>).
  useEffect(
    () =>
      bridge.onMessage((m) => {
        if (m.type === "needAsset") {
          void attachments
            .localFile(id, m.id, { kind: "image", name: "" })
            .then((a) => (a.localUri ? imageDataUri(a.localUri) : ""))
            .catch(() => "")
            .then((uri) => bridge.send({ type: "asset", id: m.id, uri }));
        } else if (m.type === "pasteFile") {
          // pasted or dropped into the note: kept as an attachment like one picked from the menu
          const bin = atob(m.data);
          const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
          const file = new File([bytes], m.name, { type: m.mime });
          attachRef.current(/^image\/(png|jpeg|gif|webp)$/.test(m.mime) ? "image" : "file", file);
        } else if (m.type === "openNoteLink") {
          // a [[Title]] in the text: open that note, or offer to make it
          // looked up in all the notes, not in the saved links: a link typed a moment ago counts too
          const target = store.noteIdByTitle(m.title, id);
          if (target) go(`#/note/${target}`);
          else if (!noteRef.current?.shared) {
            void ask(t("createLinked", { title: m.title.trim() })).then((ok) => {
              if (ok)
                go(
                  `#/note/${store.createNote({ title: m.title.trim(), folderId: noteRef.current?.folderId ?? null }).id}`,
                );
            });
          }
        } else if (m.type === "viewImage") {
          void attachments
            .localFile(id, m.id, { kind: "image", name: "" })
            .then((a) => (a.localUri ? imageDataUri(a.localUri) : ""))
            .then((uri) => uri && setZoom(uri))
            .catch(() => showToast(t("attachmentUnavailable")));
        } else if (m.type === "scheduleItem") {
          setTiming({ key: m.key, text: m.text, task: store.taskForItem(id, m.key) });
        } else if (m.type === "openAsset") {
          void attachments
            .localFile(id, m.id, { kind: "file", name: "" })
            .then((a) => (a.localUri ? openFile(a.localUri, a.name) : undefined))
            .catch(() => showToast(t("attachmentUnavailable")));
        }
      }),
    [bridge, attachments, id, t, store],
  );
  // While signed in the open note follows the live socket: other people's edits show at once, and
  // so do their cursors and who is here.
  useEffect(() => {
    if (state !== "signed_in") return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    const board = new CursorBoard();
    const showCursors = () => bridge.send({ type: "cursors", cursors: board.list() });
    const offCursor = bridge.onMessage((m) => {
      if (m.type === "cursor") sendCursor(id, m.cursor);
    });
    const expiry = setInterval(() => {
      if (board.expire(Date.now())) showCursors();
    }, 15_000);
    void Promise.resolve().then(() => {
      if (cancelled) return;
      stop = followNote(id, Y.encodeStateVector(host.doc), (u) => host.applyRemote(u), {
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
  }, [state, id, host, bridge, followNote, sendBodies, sendCursor]);
  // The title is saved shortly after typing stops, and when leaving the note or the page.
  useEffect(() => {
    if (pendingTitle.current === null) return;
    const timer = setTimeout(saveTitle, 500);
    return () => clearTimeout(timer);
  }, [title]);
  useEffect(() => {
    // (captured, so it is in the database before the page's own listeners save that)
    window.addEventListener("pagehide", saveTitle, true);
    document.addEventListener("visibilitychange", saveTitle, true);
    return () => {
      window.removeEventListener("pagehide", saveTitle, true);
      document.removeEventListener("visibilitychange", saveTitle, true);
    };
  }, []);
  // A title changed on another device shows here, unless one is being typed.
  const savedTitle = note?.title;
  useEffect(() => {
    if (savedTitle !== undefined && pendingTitle.current === null) setTitle(savedTitle);
  }, [savedTitle]);
  // Reading aloud and dictation stop with the note.
  const voices = useRef<(() => void)[]>([]);
  voices.current = [reading, listening].filter((x) => x !== null);
  useEffect(() => () => voices.current.forEach((stop) => stop()), []);

  if (!note)
    return (
      <div className="page">
        <div className="empty">{t("noNotes")}</div>
      </div>
    );
  const fail = (e: unknown) => showToast(translate(lang, errorKey(e)));
  const addSubPage = () => {
    try {
      openNewNote(store, { folderId: note.folderId }, id);
    } catch (e) {
      fail(e);
    }
  };
  const attach = (kind: "image" | "file", file: File | undefined) => {
    if (!file) return;
    const attachmentId = crypto.randomUUID();
    void (kind === "image" ? keepImage(attachmentId, file) : keepFile(attachmentId, file))
      .then((picked) => {
        store.addAttachment({ ...picked, id: attachmentId, noteId: id });
        bridge.send({
          type: "command",
          command:
            picked.kind === "image"
              ? { name: "insertImage", uri: `att:${attachmentId}` }
              : {
                  name: "insertFile",
                  id: attachmentId,
                  label: `${picked.name} (${Math.max(1, Math.round(picked.size / 1024))} KB)`,
                },
        });
        void syncNow().catch(() => undefined);
      })
      .catch((e: unknown) =>
        showToast(
          t(
            e instanceof FileTooLargeError || e instanceof AttachmentTooLargeError
              ? "attachmentTooLarge"
              : errorKey(e),
          ),
        ),
      );
  };
  // Print or save as PDF: the note as a clean page in a new tab, with the print dialog opened.
  const printNote = () => {
    const html = toHtml(host.doc, note.title).replace(
      "</body>",
      '<script>addEventListener("load",function(){setTimeout(function(){print()},300)})</script></body>',
    );
    const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    const w = window.open(url, "_blank");
    if (!w) showToast(t("webPopupBlocked"));
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  attachRef.current = attach;
  const startReading = () => {
    const text = [note.title, plainText(host.doc)].filter((x) => x.trim()).join(". ");
    if (!text) return;
    const stop = readAloud(text, lang, () => setReading(null));
    setReading(() => stop);
  };
  const toggleDictation = () => {
    if (listening) {
      listening();
      setListening(null);
      return;
    }
    const stop = dictate(
      lang,
      (text) => {
        const message = transcriptToMessage(text);
        if (message) bridge.send(message);
      },
      () => setListening(null),
    );
    setListening(() => stop);
  };
  const importMarkdown = (file: File | undefined) => {
    if (!file) return;
    void file.text().then((text) => {
      if (text.length > MAX_MARKDOWN_CHARS) showToast(t("markdownTooLarge"));
      else bridge.send({ type: "command", command: { name: "insertMarkdown", markdown: text } });
    });
  };
  const saveTemplate = () => {
    const name = note.title.trim() || t("emptyNote");
    try {
      store.saveTemplate(name, stateOf(store.loadBody(id)));
      showToast(`${t("saveAsTemplate")}: ${name}`);
    } catch (e) {
      fail(e);
    }
  };
  /** Moves or nests the note; the message offers Undo, which puts it back where it was. */
  const relocate = (change: () => void) => {
    const folder = note.folderId;
    const parent = store.parentOf(id);
    try {
      change();
    } catch (e) {
      fail(e);
      return;
    }
    showToast(t("noteMoved"), {
      label: t("undo"),
      run: () => {
        try {
          store.moveNote(id, folder);
          store.setParent(id, parent);
        } catch (e) {
          fail(e);
        }
      },
    });
  };
  const remove = () => {
    store.deleteNote(id);
    showToast(t("noteDeleted"), { label: t("undo"), run: () => store.restoreNote(id) });
    go(note.folderId ? `#/notes/${note.folderId}` : "#/notes");
  };
  const action = (icon: string, label: string, fn: () => void, danger = false) => (
    <button
      className={`menu-row${danger ? " danger" : ""}`}
      onClick={() => {
        setPanel(null);
        fn();
      }}
    >
      <Icon name={icon} size={18} /> {label}
    </button>
  );

  return (
    <div className="page editor">
      {/* where this note is, always: Notes, its folder and its parents, with a way back one step */}
      <nav className="crumbs" aria-label={t("webBreadcrumb")}>
        <a className="crumb-back" href={backHref} aria-label={t("webBack")} title={t("webBack")}>
          <Icon name="chevronLeft" size={18} />
        </a>
        <ol>
          <li>
            <a href="#/notes">{t("tabNotes")}</a>
          </li>
          {folder && (
            <li>
              <a href={`#/notes/${folder.id}`}>{folder.name}</a>
            </li>
          )}
          {trail.map((a) => (
            <li key={a.id}>
              <a href={`#/note/${a.id}`}>{a.title.trim() || t("emptyNote")}</a>
            </li>
          ))}
        </ol>
      </nav>
      <div className="hero">
        {noteStyle?.icon && (
          <span className="title-icon" style={tileStyle(noteStyle.color)}>
            {noteStyle.icon}
          </span>
        )}
        <textarea
          ref={titleBox}
          rows={1}
          className="titleinput grow"
          value={title}
          placeholder={t("titlePlaceholder")}
          aria-label={t("titlePlaceholder")}
          onChange={(e) => {
            const value = e.target.value.replace(/\r?\n/g, " ");
            pendingTitle.current = value;
            setTitle(value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault(); // one title, however many lines it wraps to
          }}
        />
        {/* saved and synced, as one icon of a fixed size: the page never moves for it */}
        {saveKey !== null && (
          <span
            className={`save-state ${saveKey === "noteSynced" ? "ok" : ""}`}
            role="status"
            aria-live="polite"
            aria-label={t(saveKey)}
            title={t(saveKey)}
          >
            {saveKey === "noteSending" ? (
              <span className="save-spin" aria-hidden="true" />
            ) : (
              <Icon name={saveKey === "noteSavedOffline" ? "cloudOff" : "check"} size={18} />
            )}
          </span>
        )}
        <button
          className="icon-btn round"
          aria-label={prefs.pinned ? t("unpinNote") : t("pinNote")}
          aria-pressed={prefs.pinned}
          onClick={() => store.setPinned(id, !prefs.pinned)}
        >
          <Icon name="bookmark" />
        </button>
        <button className="icon-btn round" aria-label={t("more")} onClick={() => setPanel("menu")}>
          <Icon name="more" />
        </button>
      </div>
      {present.filter((u) => u.userId !== session.userId).length > 0 && (
        <div className="sub" role="status" aria-live="polite">
          {t("alsoHere", {
            names: present
              .filter((u) => u.userId !== session.userId)
              .map((u) => u.email || u.userId.slice(0, 8))
              .join(", "),
          })}
        </div>
      )}
      {note.tags.length > 0 && (
        <div className="chips">
          {(allTags ? note.tags : note.tags.slice(0, TAGS_SHOWN)).map((x) => (
            <a key={x} className="chip" href={`#/tag/${encodeURIComponent(x)}`}>
              #{x}
            </a>
          ))}
          {note.tags.length > TAGS_SHOWN && (
            <button
              className="chip"
              aria-expanded={allTags}
              aria-label={allTags ? t("tagsShowFewer") : t("tagsShowAll")}
              title={allTags ? t("tagsShowFewer") : t("tagsShowAll")}
              onClick={() => setAllTags((v) => !v)}
            >
              {allTags ? (
                <Icon name="chevronLeft" size={13} />
              ) : (
                `+${note.tags.length - TAGS_SHOWN}`
              )}
            </button>
          )}
        </div>
      )}
      <div className="chips note-strip">
        {subPages.map((c) => (
          <a key={c.id} className="chip" href={`#/note/${c.id}`}>
            <Icon name="note" size={14} /> {c.title.trim() || t("emptyNote")}
            {c.childCount > 0 ? ` · ${c.childCount}` : ""}
          </a>
        ))}
        {!note.shared && (
          <button className="strip-btn" onClick={addSubPage}>
            <Icon name="plus" size={14} /> {t("addSubPage")}
          </button>
        )}
        {(links.outgoing.length > 0 || links.backlinks.length > 0) && (
          <button
            className="strip-btn"
            aria-expanded={showLinks}
            onClick={() => setShowLinks((v) => !v)}
          >
            <Icon name="link" size={14} />{" "}
            {t("linksSummary", { out: links.outgoing.length, back: links.backlinks.length })}
            <Icon name={showLinks ? "chevronUp" : "chevronDown"} size={13} />
          </button>
        )}
      </div>
      {showLinks && (links.outgoing.length > 0 || links.backlinks.length > 0) && (
        <div className="links-box">
          {links.outgoing.length > 0 && (
            <div className="chips">
              <span className="label-s">{t("noteLinksTitle")}</span>
              {links.outgoing.map((l) =>
                l.id ? (
                  <a key={l.title} className="chip" href={`#/note/${l.id}`}>
                    <Icon name="link" size={14} /> {l.title}
                  </a>
                ) : (
                  <button
                    key={l.title}
                    className="chip dashed"
                    onClick={() =>
                      go(
                        `#/note/${store.createNote({ title: l.title, folderId: note.folderId }).id}`,
                      )
                    }
                  >
                    <Icon name="plus" size={14} /> {t("createLinked", { title: l.title })}
                  </button>
                ),
              )}
            </div>
          )}
          {links.backlinks.length > 0 && (
            <div className="chips">
              <span className="label-s">{t("mentionedIn")}</span>
              {links.backlinks.map((b) => (
                <a key={b.id} className="chip" href={`#/note/${b.id}`}>
                  <Icon name="note" size={14} /> {b.title.trim() || t("emptyNote")}
                </a>
              ))}
            </div>
          )}
        </div>
      )}
      {fromHere > 0 && (
        <a className="note-tasks" href="#/">
          <Icon name="task" size={16} /> {t("noteTasksBanner", { n: fromHere })}
        </a>
      )}
      {empty && (
        <div className="empty-hint" aria-live="polite">
          <b>{t("emptyNoteHint")}</b>
          <span>{t("emptyNoteBlocks")}</span>
          <span>{t("emptyNoteLink")}</span>
          <span className="starters">
            {STARTERS.map((id) => (
              <button
                key={id}
                className="btn small ghost"
                onClick={() =>
                  bridge.send({
                    type: "command",
                    command: { name: "insertMarkdown", markdown: starterMarkdown(id, lang) },
                  })
                }
              >
                {t(STARTER_LABEL[id])}
              </button>
            ))}
          </span>
        </div>
      )}
      <iframe
        ref={frame}
        className="editor"
        title={note.title || t("emptyNote")}
        sandbox="allow-scripts"
        srcDoc={editorHtml}
      />

      {panel === "menu" && (
        <Sheet title={note.title.trim() || t("emptyNote")} onClose={() => setPanel(null)}>
          <div className="menu">
            <div className="label">{t("menuGroupNote")}</div>
            {!note.shared && action("folder", t("moveTo"), () => setPanel("move"))}
            {!note.shared && action("hash", t("editTags"), () => setPanel("tags"))}
            {!note.shared && action("note", t("addSubPage"), addSubPage)}
            {!note.shared && action("layers", t("nestUnder"), () => setPanel("nest"))}
            {!note.shared && action("link", t("linkToNote"), () => setPanel("link"))}
            {!note.shared && action("droplet", t("styleMenu"), () => setPanel("style"))}
            {trail.length > 0 &&
              action("chevronLeft", t("makeTopLevel"), () => {
                relocate(() => store.setParent(id, null));
              })}
            {!note.shared && action("copy", t("saveAsTemplate"), saveTemplate)}
            <div className="label">{t("menuGroupShare")}</div>
            {state === "signed_in" &&
              !note.shared &&
              action("users", t("share"), () => setPanel("share"))}
            {action("book", t("webReadingView"), () => setPanel("read"))}
            {action("printer", t("webPrint"), printNote)}
            {action("download", t("webDownloadMd"), () =>
              download(
                `${exportFileName(note.title, "note")}.md`,
                toMarkdown(host.doc, note.title),
              ),
            )}
            {!note.shared && action("image", t("addImage"), () => imageInput.current?.click())}
            {!note.shared && action("paperclip", t("attachFile"), () => anyInput.current?.click())}
            {action("upload", t("importMarkdown"), () => fileInput.current?.click())}
            <div className="label">{t("menuGroupAi")}</div>
            {canRead() &&
              (reading
                ? action("x", t("stopReading"), () => reading())
                : action("mic", t("readAloud"), startReading))}
            {canDictate() && action("mic", t("dictate"), toggleDictation)}
            {state === "signed_in" && action("spark", t("aiSummary"), () => setPanel("ai"))}
            {state === "signed_in" &&
              note.version > 0 &&
              action("message", t("chatAboutThis"), () => go(`#/ask/${id}`))}
            {state === "signed_in" && (
              <>
                <div className="label">{t("menuGroupHistory")}</div>
                {action("message", t("comments"), () => setPanel("comments"))}
                {action("clock", t("versionHistory"), () => setPanel("history"))}
              </>
            )}
            <div className="label">{t("menuGroupDanger")}</div>
            {action("trash", t("delete"), remove, true)}
          </div>
        </Sheet>
      )}
      {zoom && (
        <div
          className="lightbox"
          role="dialog"
          aria-label={t("addImage")}
          onClick={() => setZoom(null)}
        >
          <img src={zoom} alt="" />
          <button className="icon-btn round" aria-label={t("close")} onClick={() => setZoom(null)}>
            <Icon name="x" />
          </button>
        </div>
      )}
      {panel === "style" && (
        <StylePicker
          title={t("styleMenu")}
          initial={noteStyle}
          onSave={(st) => store.setStyle(id, st)}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "read" && (
        <Sheet title={note.title.trim() || t("emptyNote")} onClose={() => setPanel(null)} wide>
          <iframe
            className="reader"
            title={t("webReadingView")}
            sandbox=""
            srcDoc={toHtml(host.doc, note.title)}
          />
          <div className="actions">
            <span className="grow" />
            <button className="btn ghost" onClick={printNote}>
              <Icon name="printer" size={16} /> {t("webPrint")}
            </button>
          </div>
        </Sheet>
      )}
      {panel === "share" && <SharePanel noteId={id} onClose={() => setPanel(null)} />}
      {panel === "comments" && <CommentsPanel noteId={id} onClose={() => setPanel(null)} />}
      {panel === "history" && (
        <HistoryPanel
          noteId={id}
          currentText={plainText(host.doc)}
          onRestore={(st) => {
            const before = host.restore(st);
            showToast(
              t("versionRestored"),
              before
                ? {
                    label: t("undo"),
                    // after the note was left its editor is gone: undo on the stored text instead
                    run: () =>
                      open.current ? host.restore(before) : restoreStored(store, id, before),
                  }
                : undefined,
            );
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "ai" && (
        <AiPanel noteId={id} version={note.version} onClose={() => setPanel(null)} />
      )}
      <input
        ref={imageInput}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={(e) => {
          attach("image", e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={anyInput}
        type="file"
        hidden
        onChange={(e) => {
          attach("file", e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={fileInput}
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        hidden
        onChange={(e) => {
          importMarkdown(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {panel === "tags" && (
        <NameSheet
          title={t("editTags")}
          initial={note.tags.join(", ")}
          placeholder="work, ideas"
          allowEmpty
          submitLabel={t("save")}
          cancelLabel={t("cancel")}
          onSubmit={(v) => {
            try {
              store.updateNote(id, {
                tags: v
                  .split(",")
                  .map((x) => x.trim())
                  .filter(Boolean),
              });
            } catch (e) {
              fail(e);
            }
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "move" && (
        <PickerSheet
          title={t("moveTo")}
          icon="folder"
          choices={(q) =>
            folderChoices(folderTree, q).map((f) =>
              q.trim() === ""
                ? { id: f.id, label: f.name, depth: f.depth }
                : { id: f.id, label: f.path },
            )
          }
          first={{ label: t("topLevel"), onPick: () => relocate(() => store.moveNote(id, null)) }}
          onPick={(folderId) => relocate(() => store.moveNote(id, folderId))}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "link" && (
        <PickerSheet
          title={t("linkToNote")}
          icon="note"
          choices={(q) =>
            noteChoices(store, id, q)
              .filter((n) => n.title !== "")
              .map((n) => ({ id: n.id, label: n.title }))
          }
          onPick={(noteId) =>
            bridge.send({
              type: "command",
              command: { name: "insertText", text: `[[${store.getNote(noteId)?.title.trim()}]]` },
            })
          }
          onClose={() => setPanel(null)}
        />
      )}
      {timing && (
        <TaskSheet
          task={timing.task}
          day={today}
          initialTitle={timing.text}
          from={{ noteId: id, itemKey: timing.key }}
          onClose={() => setTiming(null)}
        />
      )}
      {panel === "nest" && (
        <PickerSheet
          title={t("nestUnder")}
          icon="note"
          choices={(q) =>
            noteChoices(store, id, q).map((n) => ({ id: n.id, label: n.title || t("emptyNote") }))
          }
          onPick={(parentId) => relocate(() => store.setParent(id, parentId))}
          onClose={() => setPanel(null)}
        />
      )}
    </div>
  );
}
