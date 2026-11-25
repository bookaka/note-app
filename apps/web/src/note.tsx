/** One note: title, trail, sub-pages, the editor and an actions sheet. */
import { useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { DocHost } from "../../mobile/src/doc-host";
import { errorKey } from "../../mobile/src/errors";
import { exportFileName, toMarkdown } from "../../mobile/src/export";
import { translate } from "../../mobile/src/i18n";
import type { FolderNode } from "../../mobile/src/store";
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import { editorHtml } from "./editor-html";
import { FrameBridge } from "./frame-bridge";
import { useSession } from "./sync";
import { download, Icon, NameSheet, Sheet, go } from "./ui";

function flatten(nodes: FolderNode[], depth = 0): { id: string; label: string }[] {
  return nodes.flatMap((n) => [
    { id: n.id, label: `${"— ".repeat(depth)}${n.name}` },
    ...flatten(n.children, depth + 1),
  ]);
}

export function NotePage({ id }: { id: string }) {
  const { t, lang } = useT();
  const store = useStore();
  const { state, followNote, sendBodies } = useSession();
  const note = useStoreQuery((s) => s.getNote(id));
  const prefs = useStoreQuery((s) => s.notePrefs(id));
  const trail = useStoreQuery((s) => s.ancestorsOf(id));
  const subPages = useStoreQuery((s) => s.listChildNotes(id));
  const folderTree = useStoreQuery((s) => s.folderTree());
  const nestTargets = useStoreQuery((s) => s.recentNotes(30)).filter((n) => n.id !== id);
  const [title, setTitle] = useState(note?.title ?? "");
  const [panel, setPanel] = useState<"menu" | "tags" | "move" | "nest" | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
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
  useEffect(() => {
    bridge.attach(frame.current);
    void host.start();
    store.markOpened(id);
    return () => {
      void host.stop();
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
  // While signed in the open note follows the live socket.
  useEffect(() => {
    if (state !== "signed_in") return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      stop = followNote(id, Y.encodeStateVector(host.doc), (u) => host.applyRemote(u), {
        stateVector: () => Y.encodeStateVector(host.doc),
      });
      sendBodies(id);
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [state, id, host, followNote, sendBodies]);
  useEffect(() => {
    if (!note || title === note.title) return;
    const timer = setTimeout(() => store.updateNote(id, { title }), 500);
    return () => clearTimeout(timer);
  }, [title, note, store, id]);

  if (!note)
    return (
      <div className="page">
        <div className="empty">{t("noNotes")}</div>
      </div>
    );
  const fail = (e: unknown) => alert(translate(lang, errorKey(e)));
  const addSubPage = () => {
    try {
      const child = store.createNote({ folderId: note.folderId });
      store.setParent(child.id, id);
      go(`#/note/${child.id}`);
    } catch (e) {
      fail(e);
    }
  };
  const remove = () => {
    store.deleteNote(id);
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
      {trail.length > 0 && (
        <div className="crumbs">
          {trail.map((a) => (
            <span key={a.id}>
              <a href={`#/note/${a.id}`}>{a.title.trim() || t("emptyNote")}</a>{" "}
              <Icon name="chevron" size={12} />
            </span>
          ))}
        </div>
      )}
      <div className="hero">
        <input
          className="titleinput grow"
          value={title}
          placeholder={t("titlePlaceholder")}
          onChange={(e) => setTitle(e.target.value)}
        />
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
      {note.tags.length > 0 && (
        <div className="chips">
          {note.tags.map((x) => (
            <a key={x} className="chip" href={`#/tag/${encodeURIComponent(x)}`}>
              #{x}
            </a>
          ))}
        </div>
      )}
      <div className="chips">
        {subPages.map((c) => (
          <a key={c.id} className="chip" href={`#/note/${c.id}`}>
            <Icon name="note" size={14} /> {c.title.trim() || t("emptyNote")}
            {c.childCount > 0 ? ` · ${c.childCount}` : ""}
          </a>
        ))}
        {!note.shared && (
          <button className="chip dashed" onClick={addSubPage}>
            <Icon name="plus" size={14} /> {t("addSubPage")}
          </button>
        )}
      </div>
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
            {trail.length > 0 &&
              action("chevronLeft", t("makeTopLevel"), () => {
                try {
                  store.setParent(id, null);
                } catch (e) {
                  fail(e);
                }
              })}
            <div className="label">{t("menuGroupShare")}</div>
            {action("download", t("webDownloadMd"), () =>
              download(
                `${exportFileName(note.title, "note")}.md`,
                toMarkdown(host.doc, note.title),
              ),
            )}
            <div className="label">{t("menuGroupDanger")}</div>
            {action("trash", t("delete"), remove, true)}
          </div>
        </Sheet>
      )}
      {panel === "tags" && (
        <NameSheet
          title={t("editTags")}
          initial={note.tags.join(", ")}
          placeholder="work, ideas"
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
        <Sheet title={t("moveTo")} onClose={() => setPanel(null)}>
          <div className="menu">
            <button
              className="menu-row"
              onClick={() => {
                store.moveNote(id, null);
                setPanel(null);
              }}
            >
              {t("topLevel")}
            </button>
            {flatten(folderTree).map((f) => (
              <button
                key={f.id}
                className="menu-row"
                onClick={() => {
                  try {
                    store.moveNote(id, f.id);
                  } catch (e) {
                    fail(e);
                  }
                  setPanel(null);
                }}
              >
                <Icon name="folder" size={18} /> {f.label}
              </button>
            ))}
          </div>
        </Sheet>
      )}
      {panel === "nest" && (
        <Sheet title={t("nestUnder")} onClose={() => setPanel(null)}>
          <div className="menu">
            {nestTargets.map((n) => (
              <button
                key={n.id}
                className="menu-row"
                onClick={() => {
                  try {
                    store.setParent(id, n.id);
                  } catch (e) {
                    fail(e);
                  }
                  setPanel(null);
                }}
              >
                <Icon name="note" size={18} /> {n.title.trim() || t("emptyNote")}
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </div>
  );
}
