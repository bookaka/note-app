/** Notes: folders as rows with a breadcrumb, pinned cards, tags and the list of notes. */
import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import { errorKey } from "../../mobile/src/errors";
import { translate, type MessageKey } from "../../mobile/src/i18n";
import {
  NOTE_SORTS,
  noteSortOf,
  sortNotes,
  type FolderNode,
  type NoteRow,
  type NoteSort,
} from "../../mobile/src/store";
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import { tintOf } from "../../mobile/src/ui/style-colors";
import { tagSummary } from "../../mobile/src/tag-summary";
import { openNewNote } from "./new-note";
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

export interface Pick {
  /** Selecting: a row is ticked instead of opened. */
  active: boolean;
  picked: boolean;
  toggle: () => void;
}

export const SORT_LABEL: Record<NoteSort, MessageKey> = {
  updated: "sortUpdated",
  created: "sortCreated",
  title: "sortTitle",
};

/** `created`: the row shows when the note was made, not when it last changed. */
export function NoteLine({ n, pick, created }: { n: NoteRow; pick?: Pick; created?: boolean }) {
  const { t, date } = useT();
  const style = useStoreQuery((s) => s.listStyles()[n.id]);
  const Row = pick?.active ? "div" : "a";
  const rowProps = pick?.active
    ? {
        role: "checkbox",
        "aria-checked": pick.picked,
        "aria-label": n.title.trim() || n.snippet.split("\n")[0] || t("emptyNote"),
        tabIndex: 0,
        onClick: pick.toggle,
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            pick.toggle();
          }
        },
      }
    : {
        href: `#/note/${n.id}`,
        // a selection starts with a right-click, Ctrl- or Cmd-click, or Space on the row
        ...(pick
          ? {
              onClick: (e: MouseEvent) => {
                if (e.ctrlKey || e.metaKey) {
                  e.preventDefault();
                  pick.toggle();
                }
              },
              onContextMenu: (e: MouseEvent) => {
                e.preventDefault();
                pick.toggle();
              },
              onKeyDown: (e: KeyboardEvent) => {
                if (e.key === " ") {
                  e.preventDefault();
                  pick.toggle();
                }
              },
            }
          : {}),
      };
  return (
    <Row className={`row link-row${pick?.picked ? " picked" : ""}`} {...rowProps}>
      {pick?.active && (
        <span className={`pick-box${pick.picked ? " on" : ""}`} aria-hidden>
          {pick.picked && <Icon name="check" size={13} />}
        </span>
      )}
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
            {tagSummary(n.tags)}
          </span>
        )}
      </span>
      <span className="meta right">
        {n.childCount > 0 && (
          <span>
            <Icon name="layers" size={12} /> {n.childCount}{" "}
          </span>
        )}
        {date(created ? n.createdAt : n.updatedAt)}
      </span>
    </Row>
  );
}

/** How many tags the row at the top of the notes shows before "+N". */
const TAG_CHIPS = 6;

export function NotesPage({ folderId, tag }: { folderId: string | null; tag?: string }) {
  const { t, lang } = useT();
  const store = useStore();
  const roots = useStoreQuery((s) => s.folderTree());
  const tags = useStoreQuery((s) => s.listTags());
  const listed = useStoreQuery((s) =>
    tag
      ? s.listNotes({ kind: "tag", tag })
      : s.listNotes(folderId ? { kind: "folder", id: folderId } : { kind: "all" }),
  );
  const sort = useStoreQuery((s) => noteSortOf(s.getSetting("noteSort")));
  const notes = useMemo(() => sortNotes(listed, sort), [listed, sort]);
  const [sheet, setSheet] = useState<"folder" | "rename" | "template" | "style" | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  // the tag row shows the most used few; the rest open on request
  const [allTags, setAllTags] = useState(false);
  // Several notes are picked with a right-click (or Ctrl-click, or Space): no separate mode button.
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
  // another folder or tag is another list: what was ticked in the last one is not on screen now
  useEffect(() => {
    setPicked(new Set());
  }, [folderId, tag]);
  const endSelecting = () => setPicked(new Set());
  useEffect(() => {
    if (!selecting) return;
    const on = (e: globalThis.KeyboardEvent) => e.key === "Escape" && setPicked(new Set());
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [selecting]);
  const deleteSelected = () => {
    const ids = [...picked];
    if (ids.length === 0) return;
    store.deleteNotes(ids);
    showToast(ids.length === 1 ? t("noteDeleted") : t("notesDeleted", { count: ids.length }), {
      label: t("undo"),
      run: () => store.restoreNotes(ids),
    });
    endSelecting();
  };
  const itemStyles = useStoreQuery((s) => s.listStyles());
  const path = folderId ? findPath(roots, folderId) : null;
  const current = path?.[path.length - 1];
  const folders = tag ? [] : current ? current.children : roots;
  const pinned = notes.filter((n) => n.pinned);
  const rest = notes.filter((n) => !n.pinned);
  const fail = (e: unknown) => showToast(translate(lang, errorKey(e)));
  const newNote = () => {
    try {
      openNewNote(store, { folderId: tag ? null : folderId, tags: tag ? [tag] : [] });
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
        {selecting ? (
          <>
            <span className="sub" role="status" aria-live="polite">
              {t("selectedNotes", { count: picked.size })}
            </span>
            <button className="btn danger" onClick={deleteSelected}>
              {t("deleteSelected")}
            </button>
            <button className="btn ghost" onClick={endSelecting}>
              {t("doneSelecting")}
            </button>
          </>
        ) : (
          <button className="btn" onClick={newNote}>
            <Icon name="plus" size={16} /> {t("newNote")}
          </button>
        )}
      </div>

      {!tag && tags.length > 0 && !folderId && (
        <div className="chips">
          {(allTags ? tags : [...tags].sort((a, b) => b.count - a.count).slice(0, TAG_CHIPS)).map(
            (x) => (
              <a key={x.tag} className="chip" href={`#/tag/${encodeURIComponent(x.tag)}`}>
                <Icon name="hash" size={13} /> {x.tag} · {x.count}
              </a>
            ),
          )}
          {tags.length > TAG_CHIPS && (
            <button
              className="chip"
              aria-expanded={allTags}
              aria-label={allTags ? t("tagsShowFewer") : t("tagsShowAll")}
              title={allTags ? t("tagsShowFewer") : t("tagsShowAll")}
              onClick={() => setAllTags((v) => !v)}
            >
              {allTags ? <Icon name="chevronLeft" size={13} /> : `+${tags.length - TAG_CHIPS}`}
            </button>
          )}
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
                className={`card pin-card${selecting && picked.has(n.id) ? " picked" : ""}`}
                href={`#/note/${n.id}`}
                {...(selecting
                  ? {
                      role: "checkbox",
                      "aria-checked": picked.has(n.id),
                      onClick: (e: MouseEvent) => {
                        e.preventDefault();
                        pickOf(n.id).toggle();
                      },
                    }
                  : {
                      onClick: (e: MouseEvent) => {
                        if (e.ctrlKey || e.metaKey) {
                          e.preventDefault();
                          pickOf(n.id).toggle();
                        }
                      },
                      onContextMenu: (e: MouseEvent) => {
                        e.preventDefault();
                        pickOf(n.id).toggle();
                      },
                    })}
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
          <div className="label-row">
            <div className="label">
              {pinned.length > 0 && sort === "updated" ? t("recent") : t("allNotes")}
            </div>
            <select
              className="sort"
              aria-label={t("sortNotes")}
              value={sort}
              onChange={(e) => store.setSetting("noteSort", e.target.value)}
            >
              {NOTE_SORTS.map((x) => (
                <option key={x} value={x}>
                  {t(SORT_LABEL[x])}
                </option>
              ))}
            </select>
          </div>
          <div className="card">
            {rest.map((n) => (
              <NoteLine key={n.id} n={n} pick={pickOf(n.id)} created={sort === "created"} />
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
