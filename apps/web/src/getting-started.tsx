/** "Getting started" on a new person's Checklist: steps ticked by what they have really done. */
import { gettingStarted, DISMISSED, type StepId } from "../../mobile/src/getting-started";
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import type { Task } from "../../mobile/src/tasks/model";
import { Icon, go } from "./ui";

export function GettingStarted({
  tasks,
  signedIn,
  onAddTask,
  onNewNote,
}: {
  tasks: Task[];
  signedIn: boolean;
  onAddTask: () => void;
  onNewNote: () => void;
}) {
  const { t } = useT();
  const store = useStore();
  const dismissed = useStoreQuery((s) => s.getSetting("gettingStarted"));
  const noteCount = useStoreQuery((s) => s.recentNotes(1).length);
  const progress = gettingStarted({ tasks, noteCount, signedIn, dismissed });
  if (!progress.show) return null;
  const act = (id: StepId) => {
    if (id === "task") onAddTask();
    else if (id === "note") onNewNote();
    else if (id === "sync") go("/login");
  };
  return (
    <section className="gs-card" aria-label={t("gettingStarted")}>
      <div className="gs-head">
        <b>{t("gettingStarted")}</b>
        <span className="sub">
          {progress.doneCount}/{progress.steps.length}
        </span>
        <span className="grow" />
        <button
          className="icon-btn"
          aria-label={t("gettingStartedDismiss")}
          onClick={() => store.setSetting("gettingStarted", DISMISSED)}
        >
          <Icon name="x" size={16} />
        </button>
      </div>
      {progress.steps.map((s) => (
        <button
          key={s.id}
          className={`gs-step${s.done ? " done" : ""}`}
          disabled={s.done || s.id === "tick"}
          aria-pressed={s.done}
          onClick={() => act(s.id)}
        >
          <span className="gs-dot">{s.done && <Icon name="check" size={13} />}</span>
          <span className="grow">
            <span className="gs-title">{t(s.titleKey)}</span>
            {!s.done && (
              <span className="sub gs-hint">
                {t(s.id === "tick" ? "gsTickHintWeb" : s.hintKey)}
              </span>
            )}
          </span>
        </button>
      ))}
    </section>
  );
}
