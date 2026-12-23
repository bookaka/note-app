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
import { useRecallWith } from "../../mobile/src/sync/recall-hook";
import { taskIntent, tasksFor, type TaskIntent } from "../../mobile/src/tasks/intent";
import { useTasks } from "../../mobile/src/tasks/use-tasks";
import { TaskLine } from "./checklist";
import { NoteLine } from "./notes";
import { TaskSheet } from "./task-sheet";
import type { Task } from "../../mobile/src/tasks/model";
import { useSession } from "./sync";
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
  // "what do I need to do today": answered from the task list in this browser
  const intent = useMemo(
    () => (q.trim() === "" || hasOperators(parsed) ? null : taskIntent(parsed.text, today)),
    [q, parsed, today],
  );
  const intentHits = useMemo(
    () => (intent ? tasksFor(intent, tasks, today) : []),
    [intent, tasks, today],
  );
  // "what did I note about the rent": answered by the server from the meaning of your notes
  const { api, state } = useSession();
  const { result: meaning, loading: asking } = useRecallWith(api, state === "signed_in", q);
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
      {state === "signed_in" && q.trim() === "" && (
        // the bottom bar of a phone has no room for the chat: it is reached from here
        <a className="chip phone-only" href="#/ask">
          <Icon name="spark" size={14} /> {t("askAi")}
        </a>
      )}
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
      {active &&
        hits.length === 0 &&
        matching.length === 0 &&
        intent === null &&
        !asking &&
        (meaning?.hits.length ?? 0) === 0 && (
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
      {intent !== null && (
        <>
          <div className="label">{t(intentLabel(intent))}</div>
          <div className="card" data-testid="intent-tasks">
            {intentHits.length === 0 ? (
              <div className="sub pad">{t("intentNothing")}</div>
            ) : (
              intentHits
                .slice(0, 30)
                .map(({ task, day }) => (
                  <TaskLine key={`${task.id}-${day}`} task={task} today={today} onOpen={setOpen} />
                ))
            )}
          </div>
        </>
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
      {(asking || (meaning?.hits.length ?? 0) > 0) && (
        <>
          <div className="label">{t("recallMeaning")}</div>
          {meaning?.when && (
            <div className="sub">{t("recallWhen", { label: meaning.when.label })}</div>
          )}
          {meaning?.mode === "words" && <div className="sub">{t("recallWordsOnly")}</div>}
          {(meaning?.hits.length ?? 0) > 0 && (
            <div className="card" data-testid="meaning-hits">
              {meaning?.hits.map((h) => (
                <a key={h.note_id} className="hit" href={`#/note/${h.note_id}`}>
                  <b>{h.title || t("untitled")}</b>
                  <span className="sub">
                    {new Date(h.updated_at).toLocaleDateString()}
                    {h.passages.length > 1
                      ? ` · ${t("recallPassages", { n: h.passages.length })}`
                      : ""}
                  </span>
                  {h.passages.slice(0, 2).map((ps) => (
                    <span key={ps.seq} className="passage">
                      {ps.heading !== "" ? `${ps.heading}: ` : ""}
                      {ps.text}
                    </span>
                  ))}
                </a>
              ))}
            </div>
          )}
          {(meaning?.hits.length ?? 0) > 0 && (
            <a className="chip" href={`#/ask/-/${encodeURIComponent(q.trim())}`}>
              {t("recallAsk")}
            </a>
          )}
        </>
      )}
      {open && <TaskSheet task={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function intentLabel(intent: TaskIntent) {
  switch (intent.kind) {
    case "today":
      return "intentToday" as const;
    case "overdue":
      return "intentOverdue" as const;
    case "day":
      return intent.word === "tomorrow"
        ? ("intentTomorrow" as const)
        : ("intentYesterday" as const);
    case "week":
      return intent.word === "this" ? ("intentThisWeek" as const) : ("intentNextWeek" as const);
  }
}
