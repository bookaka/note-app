/** Overdue tasks, one at a time: do it today, tomorrow or next week, mark it done, or let it go. */
import { useState } from "react";
import { useStore, useT } from "../../mobile/src/store/provider";
import { addDays, weekdayOf } from "../../mobile/src/tasks/dates";
import { relativeDay } from "../../mobile/src/tasks/format";
import { completeTask } from "../../mobile/src/tasks/link";
import type { Task } from "../../mobile/src/tasks/model";
import { showToast } from "./toast";
import { Icon, Sheet } from "./ui";

/** The next Monday after a day (a week's fresh start). */
function nextMonday(day: string): string {
  const wd = weekdayOf(day); // 0 = Sunday
  return addDays(day, (8 - wd) % 7 || 7);
}

export function TriageSheet({
  tasks,
  today,
  onClose,
}: {
  tasks: Task[];
  today: string;
  onClose: () => void;
}) {
  const { t, lang } = useT();
  const store = useStore();
  const [i, setI] = useState(0);
  const task = tasks[i];
  const next = () => (i + 1 >= tasks.length ? onClose() : setI(i + 1));
  const move = (day: string) => {
    if (!task) return;
    const before = task.day;
    store.updateTask(task.id, { day });
    showToast(`${task.title} → ${relativeDay(lang, day, today)}`, {
      label: t("undo"),
      run: () => store.updateTask(task.id, { day: before }),
    });
    next();
  };
  if (!task) return null;
  return (
    <Sheet title={`${t("webTriage")} · ${i + 1}/${tasks.length}`} onClose={onClose}>
      <div className="form">
        <div className="triage-card">
          <b style={{ fontSize: 18 }}>{task.title}</b>
          {task.day && (
            <span className="meta" style={{ color: "var(--danger)" }}>
              {relativeDay(lang, task.day, today)}
            </span>
          )}
        </div>
        <div className="triage-grid">
          <button className="btn" onClick={() => move(today)}>
            {t("filterToday")}
          </button>
          <button className="btn ghost" onClick={() => move(addDays(today, 1))}>
            {t("webTomorrow")}
          </button>
          <button className="btn ghost" onClick={() => move(nextMonday(today))}>
            {t("webNextWeek")}
          </button>
          <button
            className="btn ghost"
            onClick={() => {
              completeTask(store, task, true, today);
              next();
            }}
          >
            <Icon name="check" size={16} /> {t("actionDone")}
          </button>
          <button
            className="btn danger"
            onClick={() => {
              const steps = store.subtasksOf(task.id);
              store.deleteTask(task.id);
              showToast(t("taskDeleted"), {
                label: t("undo"),
                run: () => {
                  store.restoreTask(task);
                  for (const s of steps) store.restoreTask(s);
                },
              });
              next();
            }}
          >
            {t("deleteTask")}
          </button>
          <button className="btn ghost" onClick={next}>
            {t("webFocusSkip")}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
