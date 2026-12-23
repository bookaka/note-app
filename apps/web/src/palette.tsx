/** The command palette (Ctrl+K or Cmd+K): find a note, a task or a folder, or run a command. */
import { openNewTask } from "./checklist";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import { fold } from "../../mobile/src/store/text";
import { useTasks } from "../../mobile/src/tasks/use-tasks";
import type { MessageKey } from "../../mobile/src/i18n";
import { relativeDay } from "../../mobile/src/tasks/format";
import type { Task } from "../../mobile/src/tasks/model";
import { openNewNote } from "./new-note";
import { go, Icon, useDialog, isEnter } from "./ui";

interface Item {
  id: string;
  icon: string;
  label: string;
  hint?: string;
  run: () => void;
}

const MAX_PER_GROUP = 6;

export function Palette({
  onClose,
  onOpenTask,
}: {
  onClose: () => void;
  onOpenTask: (task: Task) => void;
}) {
  const { t, lang } = useT();
  const store = useStore();
  const { tasks, today } = useTasks();
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);
  const hits = useStoreQuery((s) => s.search(q));
  const folders = useStoreQuery((s) => s.folderTree());

  const commands: { key: MessageKey; icon: string; run: () => void }[] = useMemo(
    () => [
      { key: "newNote", icon: "plus", run: () => openNewNote(store) },
      {
        key: "addTask",
        icon: "task",
        run: () => {
          go("#/");
          setTimeout(openNewTask, 120);
        },
      },
      { key: "tabChecklist", icon: "task", run: () => go("#/") },
      { key: "tabCalendar", icon: "calendar", run: () => go("#/calendar") },
      { key: "tabNotes", icon: "note", run: () => go("#/notes") },
      { key: "webFocusTitle", icon: "clock", run: () => go("#/focus") },
      { key: "settings", icon: "settings", run: () => go("#/settings") },
      { key: "trash", icon: "trash", run: () => go("#/trash") },
      {
        key: "themeDark",
        icon: "moon",
        run: () => store.setSetting("theme", "dark"),
      },
      {
        key: "themeLight",
        icon: "sun",
        run: () => store.setSetting("theme", "light"),
      },
    ],
    [store],
  );

  const groups = useMemo(() => {
    const needle = fold(q.trim());
    const out: { title: string; items: Item[] }[] = [];
    const cmd = commands
      .filter((c) => needle === "" || fold(t(c.key)).includes(needle))
      .slice(0, needle === "" ? 10 : MAX_PER_GROUP)
      .map<Item>((c) => ({ id: `c:${c.key}`, icon: c.icon, label: t(c.key), run: c.run }));
    if (needle !== "") {
      const notes = hits.slice(0, MAX_PER_GROUP).map<Item>((h) => ({
        id: `n:${h.note.id}`,
        icon: "note",
        label: h.note.title.trim() || h.note.snippet.split("\n")[0] || t("emptyNote"),
        hint: h.note.snippet.replace(/\s+/g, " ").slice(0, 70),
        run: () => go(`#/note/${h.note.id}`),
      }));
      if (notes.length) out.push({ title: t("tabNotes"), items: notes });
      const ts = tasks
        .filter((x) => fold(x.title).includes(needle))
        .slice(0, MAX_PER_GROUP)
        .map<Item>((x) => ({
          id: `t:${x.id}`,
          icon: "task",
          label: x.title,
          hint: x.day ? relativeDay(lang, x.day, today) : undefined,
          run: () => onOpenTask(x),
        }));
      if (ts.length) out.push({ title: t("groupTasks"), items: ts });
      const flat: { id: string; name: string }[] = [];
      const walk = (nodes: typeof folders) => {
        for (const n of nodes) {
          flat.push({ id: n.id, name: n.name });
          walk(n.children);
        }
      };
      walk(folders);
      const fs = flat
        .filter((f) => fold(f.name).includes(needle))
        .slice(0, MAX_PER_GROUP)
        .map<Item>((f) => ({
          id: `f:${f.id}`,
          icon: "folder",
          label: f.name,
          run: () => go(`#/notes/${f.id}`),
        }));
      if (fs.length) out.push({ title: t("folders"), items: fs });
    }
    if (cmd.length)
      out.push({ title: needle === "" ? t("webCommands") : t("webCommands"), items: cmd });
    return out;
  }, [q, hits, tasks, folders, commands, t, lang, today, onOpenTask]);

  const flat = groups.flatMap((g) => g.items);
  useEffect(() => setCursor(0), [q]);
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>(`[data-index="${cursor}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [cursor]);
  const choose = (item: Item | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };
  let index = -1;
  return (
    <div
      className="modal palette-wrap"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="palette"
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("webPalette")}
      >
        <div className="palette-input">
          <Icon name="search" size={18} />
          <input
            autoFocus
            value={q}
            placeholder={t("webPalettePlaceholder")}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setCursor((c) => Math.min(flat.length - 1, c + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setCursor((c) => Math.max(0, c - 1));
              } else if (isEnter(e)) {
                e.preventDefault();
                choose(flat[cursor]);
              }
            }}
          />
          <kbd>esc</kbd>
        </div>
        <div className="palette-list" ref={list} role="listbox" aria-label={t("webPalette")}>
          {q.trim() !== "" && flat.length === 0 && (
            <div className="sub" style={{ padding: 16 }}>
              {t("noResults")}
            </div>
          )}
          {groups.map((g) => (
            <div key={g.title}>
              <div className="label">{g.title}</div>
              {g.items.map((item) => {
                index++;
                const i = index;
                return (
                  <button
                    key={item.id}
                    data-index={i}
                    role="option"
                    aria-selected={i === cursor}
                    className={`palette-row${i === cursor ? " on" : ""}`}
                    onMouseMove={() => setCursor(i)}
                    onClick={() => choose(item)}
                  >
                    <Icon name={item.icon} size={18} />
                    <span className="grow">
                      <span className="name">{item.label}</span>
                      {item.hint && <span className="meta soft">{item.hint}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
