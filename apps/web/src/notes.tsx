/** Notes: folders as rows with a breadcrumb, pinned cards, tags and the list of notes. */
import { useState } from "react";
import { errorKey } from "../../mobile/src/errors";
import { translate } from "../../mobile/src/i18n";
import type { FolderNode, NoteRow } from "../../mobile/src/store";
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import { tintOf } from "../../mobile/src/ui/style-colors";
import { StylePicker } from "./style-picker";
import { TemplateSheet } from "./templates";
import { Icon, NameSheet, go } from "./ui";
import { showToast } from "./toast";
import { ask } from "./confirm";

function findPath(nodes: FolderNode[], id: string, trail: FolderNode[] = []): FolderNode[] | null {
  for (const n of nodes) {
    const here = [...trail, n];
    if (n.id === id) return here;
    const deeper = findPath(n.children, id, here);
    if (deeper) return deeper;
  }
  return null;
}
const countNotes = (n: FolderNode): number =>
  n.noteCount + n.children.reduce((a, c) => a + countNotes(c), 0);
const TINTS = ["#E0B15C", "#6CC9A0", "#F08A7E", "#97A1F5", "#C79BF2", "#6CB8E0"];

/** The colour and icon of a note or folder as a tile style: a tint behind, the icon or a default. */
export function tileStyle(
  color: string | undefined,
  fallback?: string,
): { background: string; color: string } | undefined {
  const tint = tintOf(color ?? "") ?? fallback;
  return tint ? { background: `${tint}33`, color: tint } : undefined;
}

export function NoteLine({ n }: { n: NoteRow }) {
  const { t, date } = useT();
  const style = useStoreQuery((s) => s.listStyles()[n.id]);
  return (
    <a className="row link-row" href={`#/note/${n.id}`}>
      <span className="tile" style={tileStyle(style?.color)}>
        {style?.icon ? (
          <span style={{ fontSize: 19 }}>{style.icon}</span>
        ) : (
          <Icon name={n.locked ? "pin" : "note"} size={18} />
        )}
      </span>
      <span className="grow">
        <span className="name">{n.title.trim() || n.snippet.split("\n")[0] || t("emptyNote")}</span>
        {!n.locked && n.snippet.trim() && (
          <span className="meta soft">{n.snippet.replace(/\s+/g, " ").slice(0, 110)}</span>
        )}
        {n.tags.length > 0 && (
          <span className="meta" style={{ color: "var(--accent)" }}>
            {n.tags.map((x) => `#${x}`).join("  ")}
          </span>
        )}
      </span>
      <span className="meta right">
        {n.childCount > 0 && (
          <span>
            <Icon name="layers" size={12} /> {n.childCount}{" "}
          </span>
        )}
        {date(n.updatedAt)}
      </span>
    </a>
  );
}

export function NotesPage({ folderId, tag }: { folderId: string | null; tag?: string }) {
  const { t, lang } = useT();
  const store = useStore();
  const roots = useStoreQuery((s) => s.folderTree());
  const tags = useStoreQuery((s) => s.listTags());
  const notes = useStoreQuery((s) =>
    tag
      ? s.listNotes({ kind: "tag", tag })
      : s.listNotes(folderId ? { kind: "folder", id: folderId } : { kind: "all" }),
  );
  const [sheet, setSheet] = useState<"folder" | "rename" | "template" | "style" | null>(null);
  const itemStyles = useStoreQuery((s) => s.listStyles());
  const path = folderId ? findPath(roots, folderId) : null;
  const current = path?.[path.length - 1];
  const folders = tag ? [] : current ? current.children : roots;
  const pinned = notes.filter((n) => n.pinned);
  const rest = notes.filter((n) => !n.pinned);
  const fail = (e: unknown) => showToast(translate(lang, errorKey(e)));
  const newNote = () => {
    try {
      const n = store.createNote({ folderId: tag ? null : folderId, tags: tag ? [tag] : [] });
      go(`#/note/${n.id}`);
    } catch (e) {
      fail(e);
    }
  };
  return (
    <div className="page">
      {(path || tag) && (
        <div className="crumbs">
          <a href="#/notes">{t("tabNotes")}</a>
          {path?.map((f) => (
            <span key={f.id}>
              <Icon name="chevron" size={12} /> <a href={`#/notes/${f.id}`}>{f.name}</a>
            </span>
          ))}
          {tag && (
            <span>
              <Icon name="chevron" size={12} /> #{tag}
            </span>
          )}
        </div>
      )}
      <div className="hero">
        <h2 className="title grow">{tag ? `#${tag}` : (current?.name ?? t("tabNotes"))}</h2>
        {current && (
          <>
            <button className="btn ghost small" onClick={() => setSheet("rename")}>
              {t("rename")}
            </button>
            <button className="btn ghost small" onClick={() => setSheet("style")}>
              {t("styleMenu")}
            </button>
            <button
              className="btn danger small"
              onClick={async () => {
                if (
                  await ask(
                    t("confirmDeleteFolder", { name: current.name, count: countNotes(current) }),
                  )
                ) {
                  try {
                    store.deleteFolder(current.id);
                    go(current.parentId ? `#/notes/${current.parentId}` : "#/notes");
                  } catch (e) {
                    fail(e);
                  }
                }
              }}
            >
              {t("delete")}
            </button>
          </>
        )}
        <button className="btn ghost" onClick={() => setSheet("folder")}>
          <Icon name="folder" size={16} /> {t("newFolder")}
        </button>
        <button className="btn ghost" onClick={() => setSheet("template")}>
          <Icon name="copy" size={16} /> {t("fromTemplate")}
        </button>
        <button className="btn" onClick={newNote}>
          <Icon name="plus" size={16} /> {t("newNote")}
        </button>
      </div>

      {!tag && tags.length > 0 && !folderId && (
        <div className="chips">
          {tags.map((x) => (
            <a key={x.tag} className="chip" href={`#/tag/${encodeURIComponent(x.tag)}`}>
              <Icon name="hash" size={13} /> {x.tag} · {x.count}
            </a>
          ))}
        </div>
      )}

      {folders.length > 0 && (
        <div className="card">
          {folders.map((f, i) => (
            <a key={f.id} className="row link-row" href={`#/notes/${f.id}`}>
              <span
                className="tile"
                style={tileStyle(itemStyles[f.id]?.color, TINTS[i % TINTS.length])}
              >
                {itemStyles[f.id]?.icon ? (
                  <span style={{ fontSize: 19 }}>{itemStyles[f.id]?.icon}</span>
                ) : (
                  <Icon name="folder" size={18} />
                )}
              </span>
              <span className="grow">
                <span className="name">{f.name}</span>
                <span className="meta">{t("noteCount", { count: countNotes(f) })}</span>
              </span>
              <Icon name="chevron" size={16} />
            </a>
          ))}
        </div>
      )}

      {pinned.length > 0 && (
        <>
          <div className="label">{t("pinned")}</div>
          <div className="cards">
            {pinned.map((n) => (
              <a
                key={n.id}
                className="card pin-card"
                href={`#/note/${n.id}`}
                style={
                  itemStyles[n.id]?.color
                    ? { borderColor: tintOf(itemStyles[n.id]!.color) ?? undefined }
                    : undefined
                }
              >
                <span className="meta">
                  {itemStyles[n.id]?.icon ? (
                    <span style={{ fontSize: 16 }}>{itemStyles[n.id]?.icon}</span>
                  ) : (
                    <Icon name="bookmark" size={14} />
                  )}
                </span>
                <b>{n.title.trim() || n.snippet.split("\n")[0] || t("emptyNote")}</b>
                <span className="meta soft">{n.snippet.slice(0, 140)}</span>
              </a>
            ))}
          </div>
        </>
      )}

      {rest.length > 0 && (
        <>
          <div className="label">{pinned.length > 0 ? t("recent") : t("allNotes")}</div>
          <div className="card">
            {rest.map((n) => (
              <NoteLine key={n.id} n={n} />
            ))}
          </div>
        </>
      )}
      {notes.length === 0 && folders.length === 0 && (
        <div className="empty">
          <span className="empty-icon">
            <Icon name="note" size={28} />
          </span>
          <b>{t("notesEmptyTitle")}</b>
          <div>{t("notesEmptyText")}</div>
          <div className="suggest">
            <button className="btn" onClick={newNote}>
              {t("writeFirstNote")}
            </button>
          </div>
        </div>
      )}

      {sheet === "template" && (
        <TemplateSheet folderId={tag ? null : folderId} onClose={() => setSheet(null)} />
      )}
      {sheet === "folder" && (
        <NameSheet
          title={t("newFolder")}
          submitLabel={t("save")}
          cancelLabel={t("cancel")}
          onSubmit={(name) => {
            try {
              store.createFolder(name, current?.id ?? null);
            } catch (e) {
              fail(e);
            }
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "style" && current && (
        <StylePicker
          title={current.name}
          initial={itemStyles[current.id]}
          onSave={(st) => store.setStyle(current.id, st)}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "rename" && current && (
        <NameSheet
          title={t("rename")}
          initial={current.name}
          submitLabel={t("save")}
          cancelLabel={t("cancel")}
          onSubmit={(name) => {
            try {
              store.renameFolder(current.id, name);
            } catch (e) {
              fail(e);
            }
          }}
          onClose={() => setSheet(null)}
        />
      )}
    </div>
  );
}
