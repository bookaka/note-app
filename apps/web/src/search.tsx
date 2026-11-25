/** Search over notes (title, text, tags) and tasks. */
import { useMemo, useState } from "react";
import { useStoreQuery, useT } from "../../mobile/src/store/provider";
import { fold } from "../../mobile/src/store/text";
import { useTasks } from "../../mobile/src/tasks/use-tasks";
import { TaskLine } from "./checklist";
import { NoteLine } from "./notes";
import { TaskSheet } from "./task-sheet";
import type { Task } from "../../mobile/src/tasks/model";
import { Icon } from "./ui";

export function SearchPage() {
  const { t } = useT();
  const [q, setQ] = useState("");
  const hits = useStoreQuery((s) => s.search(q));
  const { tasks, today } = useTasks();
  const [open, setOpen] = useState<Task | null>(null);
  const matching = useMemo(() => {
    const needle = fold(q.trim());
    return needle === "" ? [] : tasks.filter((x) => fold(x.title).includes(needle)).slice(0, 30);
  }, [tasks, q]);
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
        </div>
      )}
      {q.trim() !== "" && hits.length === 0 && matching.length === 0 && (
        <div className="empty">
          <div>{t("noResults")}</div>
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
              <NoteLine key={h.note.id} n={h.note} />
            ))}
          </div>
        </>
      )}
      {open && <TaskSheet task={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
