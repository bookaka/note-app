/** Search over notes (title, text, tags) and tasks. */
import { useMemo, useState } from "react";
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import {
  hasOperators,
  noResultActions,
  noteMatches,
  OPERATORS,
  parseSearchQuery,
  taskMatches,
  wantsNotes,
  wantsTasks,
} from "../../mobile/src/search-query";
import { useTasks } from "../../mobile/src/tasks/use-tasks";
import { TaskLine } from "./checklist";
import { NoteLine } from "./notes";
import { TaskSheet } from "./task-sheet";
import type { Task } from "../../mobile/src/tasks/model";
import { Icon, go } from "./ui";

export function SearchPage() {
  const { t } = useT();
  const store = useStore();
  const [q, setQ] = useState("");
  const parsed = useMemo(() => parseSearchQuery(q), [q]);
  const active = parsed.text !== "" || hasOperators(parsed);
  const hits = useStoreQuery((s) => {
    if (!active || !wantsNotes(parsed)) return [];
    const base =
      parsed.text !== "" ? s.search(parsed.text).map((h) => h.note) : s.listNotes({ kind: "all" });
    return base.filter((n) => noteMatches(n, parsed));
  });
  const { tasks, today } = useTasks();
  const [open, setOpen] = useState<Task | null>(null);
  const matching = useMemo(
    () =>
      active && wantsTasks(parsed) ? tasks.filter((x) => taskMatches(x, parsed)).slice(0, 30) : [],
    [tasks, parsed, active],
  );
  return (
    <div className="page">
      <h2 className="title">{t("tabSearch")}</h2>
      <div className="add">
        <span className="field search-field">
          <Icon name="search" size={18} />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("searchEverything")}
            aria-label={t("tabSearch")}
          />
          {q && (
            <button className="icon-btn" aria-label={t("clear")} onClick={() => setQ("")}>
              <Icon name="x" size={16} />
            </button>
          )}
        </span>
      </div>
      {q.trim() === "" && (
        <div className="empty">
          <div>{t("searchHint")}</div>
          <div className="sub">{t("searchOperators")}</div>
          <div className="suggest">
            {OPERATORS.map((op) => (
              <button
                key={op}
                onClick={() =>
                  setQ(
                    (cur) =>
                      `${cur}${cur === "" || cur.endsWith(" ") ? "" : " "}${op}${op === "#" ? "" : " "}`,
                  )
                }
              >
                {op}
              </button>
            ))}
          </div>
        </div>
      )}
      {active && hits.length === 0 && matching.length === 0 && (
        <div className="empty">
          <div>{parsed.text !== "" ? t("noResultsFor", { q: parsed.text }) : t("noResults")}</div>
          <div className="suggest">
            {noResultActions(parsed).map((a) =>
              a === "clear" ? (
                <button key={a} onClick={() => setQ(parsed.text)}>
                  {t("clearFilters")}
                </button>
              ) : a === "note" ? (
                <button
                  key={a}
                  onClick={() => go(`#/note/${store.createNote({ title: parsed.text }).id}`)}
                >
                  {t("createNoteNamed", { q: parsed.text })}
                </button>
              ) : (
                <button
                  key={a}
                  onClick={() => {
                    store.createTask({ title: parsed.text, day: today });
                    go("#/");
                  }}
                >
                  {t("addTaskNamed", { q: parsed.text })}
                </button>
              ),
            )}
          </div>
        </div>
      )}
      {matching.length > 0 && (
        <>
          <div className="label">{t("groupTasks")}</div>
          <div className="card">
            {matching.map((x) => (
              <TaskLine key={x.id} task={x} today={today} onOpen={setOpen} />
            ))}
          </div>
        </>
      )}
      {hits.length > 0 && (
        <>
          <div className="label">{t("tabNotes")}</div>
          <div className="card">
            {hits.map((h) => (
              <NoteLine key={h.id} n={h} />
            ))}
          </div>
        </>
      )}
      {open && <TaskSheet task={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
