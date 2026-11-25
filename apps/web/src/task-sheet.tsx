/** Create or edit a task: title, day, time range, reminder, repeat, list, priority, steps. */
import { useState } from "react";
import { errorKey } from "../../mobile/src/errors";
import { translate } from "../../mobile/src/i18n";
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import {
  defaultRemind,
  noTime,
  setDay,
  setEnd,
  setRemind,
  setRepeat,
  setStart,
  type TimeValue,
} from "../../mobile/src/tasks/edit";
import type { Repeat, Task } from "../../mobile/src/tasks/model";
import { toDay } from "../../mobile/src/tasks/dates";
import { showToast } from "./toast";
import { Icon, Sheet } from "./ui";

const hhmm = (min: number | null): string =>
  min === null
    ? ""
    : `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const toMin = (v: string): number | null => {
  const m = /^(\d{2}):(\d{2})$/.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

const REMINDS = [0, 5, 10, 15, 30, 60, 1440];

export function TaskSheet({
  task,
  day,
  onClose,
}: {
  task?: Task;
  /** The day a new task starts on. */
  day?: string | null;
  onClose: () => void;
}) {
  const { t, lang } = useT();
  const store = useStore();
  const today = toDay(new Date());
  const remindDefault = defaultRemind(useStoreQuery((s) => s.getSetting("defaultRemind")));
  const [title, setTitle] = useState(task?.title ?? "");
  const [list, setList] = useState(task?.list ?? "");
  const [priority, setPriority] = useState(task?.priority ?? false);
  const [when, setWhen] = useState<TimeValue>(
    task
      ? {
          day: task.day,
          startMin: task.startMin,
          endMin: task.endMin,
          remindMin: task.remindMin,
          repeat: task.repeat,
        }
      : { ...noTime, day: day ?? null },
  );
  const [error, setError] = useState<string | null>(null);
  const steps = useStoreQuery((s) => (task ? s.subtasksOf(task.id) : []));
  const [step, setStep] = useState("");
  const noteTitle = useStoreQuery((s) =>
    task?.noteId ? s.getNote(task.noteId)?.title : undefined,
  );

  const save = () => {
    try {
      const patch = { title: title.trim(), list: list.trim(), priority, ...when };
      if (task) store.updateTask(task.id, patch);
      else store.createTask(patch);
      onClose();
    } catch (e) {
      setError(translate(lang, errorKey(e)));
    }
  };
  const addStep = () => {
    if (!task || step.trim() === "") return;
    store.createTask({ title: step.trim(), parentId: task.id });
    setStep("");
  };

  return (
    <Sheet title={task ? t("taskDetails") : t("quickAddTitle")} onClose={onClose}>
      <div className="form">
        <input
          className="field"
          autoFocus
          value={title}
          placeholder={t("taskTitlePlaceholder")}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && title.trim() && save()}
        />
        <div className="two">
          <label>
            <span className="label-s">{t("today")}</span>
            <input
              className="field"
              type="date"
              value={when.day ?? ""}
              onChange={(e) => setWhen(setDay(when, e.target.value || null))}
            />
          </label>
          <label>
            <span className="label-s">{t("repeatLabel")}</span>
            <select
              className="field"
              value={when.repeat}
              onChange={(e) => setWhen(setRepeat(when, e.target.value as Repeat, today))}
            >
              <option value="none">{t("repeatNone")}</option>
              <option value="daily">{t("repeatDaily")}</option>
              <option value="weekdays">{t("repeatWeekdays")}</option>
              <option value="weekly">{t("repeatWeekly")}</option>
              <option value="monthly">{t("repeatMonthly")}</option>
            </select>
          </label>
        </div>
        <div className="two">
          <label>
            <span className="label-s">{t("startLabel")}</span>
            <input
              className="field"
              type="time"
              value={hhmm(when.startMin)}
              onChange={(e) => setWhen(setStart(when, toMin(e.target.value), today, remindDefault))}
            />
          </label>
          <label>
            <span className="label-s">{t("endLabel")}</span>
            <input
              className="field"
              type="time"
              disabled={when.startMin === null}
              value={hhmm(when.endMin)}
              onChange={(e) => setWhen(setEnd(when, toMin(e.target.value)))}
            />
          </label>
        </div>
        <label>
          <span className="label-s">{t("webReminderLabel")}</span>
          <select
            className="field"
            disabled={when.startMin === null}
            value={when.remindMin === null ? "none" : String(when.remindMin)}
            onChange={(e) =>
              setWhen(setRemind(when, e.target.value === "none" ? null : Number(e.target.value)))
            }
          >
            <option value="none">{t("remindNone")}</option>
            {REMINDS.map((m) => (
              <option key={m} value={m}>
                {m === 0
                  ? t("remindAtStart")
                  : m % 1440 === 0
                    ? t("remindDays", { n: m / 1440 })
                    : m % 60 === 0
                      ? t("remindHours", { n: m / 60 })
                      : t("remindMinutes", { n: m })}
              </option>
            ))}
          </select>
        </label>
        <div className="two">
          <label>
            <span className="label-s">{t("listLabel")}</span>
            <input
              className="field"
              value={list}
              placeholder={t("listPlaceholder")}
              onChange={(e) => setList(e.target.value)}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={priority}
              onChange={(e) => setPriority(e.target.checked)}
            />
            <span>{t("priorityLabel")}</span>
          </label>
        </div>

        {task && task.parentId === null && (
          <div>
            <div className="label-s">{t("stepsLabel")}</div>
            {steps.map((s) => (
              <div className="step" key={s.id}>
                <button
                  className={`tick small${s.doneDay ? " done" : ""}`}
                  aria-label={s.title}
                  onClick={() =>
                    store.updateTask(s.id, { doneDay: s.doneDay ? null : today } as never)
                  }
                >
                  {s.doneDay ? <Icon name="check" size={12} /> : null}
                </button>
                <span className={s.doneDay ? "done-text grow" : "grow"}>{s.title}</span>
                <button
                  className="icon-btn"
                  aria-label={t("deleteStep")}
                  onClick={() => store.deleteTask(s.id)}
                >
                  <Icon name="x" size={16} />
                </button>
              </div>
            ))}
            <div className="add" style={{ marginTop: 6 }}>
              <input
                className="field"
                value={step}
                placeholder={t("addStep")}
                onChange={(e) => setStep(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addStep()}
              />
              <button className="btn ghost" onClick={addStep} disabled={step.trim() === ""}>
                <Icon name="plus" size={16} />
              </button>
            </div>
          </div>
        )}
        {task?.noteId && noteTitle !== undefined && (
          <a
            className="chip"
            href={`#/note/${task.noteId}`}
            onClick={onClose}
            style={{ alignSelf: "flex-start", color: "inherit", textDecoration: "none" }}
          >
            <Icon name="note" size={14} /> {noteTitle || t("untitled")}
          </a>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="actions">
          {task && (
            <button
              className="btn danger"
              onClick={() => {
                const gone = task;
                const kids = store.subtasksOf(task.id);
                store.deleteTask(task.id);
                onClose();
                showToast(t("taskDeleted"), {
                  label: t("undo"),
                  run: () => {
                    store.restoreTask(gone);
                    for (const k of kids) store.restoreTask(k);
                  },
                });
              }}
            >
              {t("deleteTask")}
            </button>
          )}
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>
            {t("cancel")}
          </button>
          <button className="btn" onClick={save} disabled={title.trim() === ""}>
            {t("save")}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
