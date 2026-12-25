/** Create or edit a task: title, day, time range, reminder, repeat, list, priority, steps. */
import { type ReactNode, useMemo, useState } from "react";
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
import { relativeDay } from "../../mobile/src/tasks/format";
import { parseQuickAdd } from "../../mobile/src/tasks/parse";
import { TaskHistory } from "./task-history";
import { showToast } from "./toast";
import { Icon, Sheet, isEnter } from "./ui";

const hhmm = (min: number | null): string =>
  min === null
    ? ""
    : `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const toMin = (v: string): number | null => {
  const m = /^(\d{2}):(\d{2})$/.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

const REMINDS = [0, 5, 10, 15, 30, 60, 1440];
const REPEAT_KEY = {
  none: "repeatNone",
  daily: "repeatDaily",
  weekdays: "repeatWeekdays",
  weekly: "repeatWeekly",
  monthly: "repeatMonthly",
} as const;

/** The text with the understood parts wrapped, so a tint can sit behind them. */
function marked(text: string, spans: { start: number; end: number; kind: string }[]) {
  const out: ReactNode[] = [];
  let at = 0;
  for (const sp of [...spans].sort((a, b) => a.start - b.start)) {
    if (sp.start < at) continue;
    out.push(text.slice(at, sp.start));
    out.push(
      <mark key={sp.start} className={`hl-${sp.kind}`}>
        {text.slice(sp.start, sp.end)}
      </mark>,
    );
    at = sp.end;
  }
  out.push(text.slice(at));
  return out;
}

export function TaskSheet({
  task,
  day,
  initialTitle,
  from,
  onSaved,
  onClose,
}: {
  task?: Task;
  /** The day a new task starts on. */
  day?: string | null;
  /** The words a new task starts with. */
  initialTitle?: string;
  /** The checklist item of a note that a new task is made from. */
  from?: { noteId: string; itemKey: string };
  /** Called with the task that was just made (not when an existing one is edited). */
  onSaved?: (task: Task) => void;
  onClose: () => void;
}) {
  const { t, lang } = useT();
  const store = useStore();
  const today = toDay(new Date());
  const remindDefault = defaultRemind(useStoreQuery((s) => s.getSetting("defaultRemind")));
  const [title, setTitle] = useState(task?.title ?? initialTitle ?? "");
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

  // A new task understands what the title says ("call mom tomorrow 9am #family !"): the day, time,
  // repeat, list and priority fill the fields that the person has not touched themselves.
  const [touched, setTouched] = useState({ when: false, list: false, priority: false });
  const parsed = useMemo(() => (task ? null : parseQuickAdd(title, today)), [task, title, today]);
  const reads = parsed !== null && parsed.spans.length > 0 && parsed.title.trim() !== "";
  const eff = useMemo(() => {
    let w = when;
    if (reads && !touched.when) {
      if (parsed.day) w = setDay(w, parsed.day);
      if (parsed.startMin !== null) w = setStart(w, parsed.startMin, today, remindDefault);
      if (parsed.endMin !== null) w = setEnd(w, parsed.endMin);
      if (parsed.repeat !== "none") w = setRepeat(w, parsed.repeat, today);
    }
    return {
      when: w,
      list: reads && !touched.list && parsed.list ? parsed.list : list,
      priority: reads && !touched.priority && parsed.priority ? true : priority,
      title: reads ? parsed.title.trim() : title.trim(),
    };
  }, [reads, parsed, touched, when, list, priority, title, today, remindDefault]);
  const editWhen = (next: TimeValue) => {
    setWhen(next);
    setTouched((c) => ({ ...c, when: true }));
  };

  const save = () => {
    try {
      const patch = {
        title: eff.title,
        list: eff.list.trim(),
        priority: eff.priority,
        ...eff.when,
      };
      if (task) store.updateTask(task.id, patch);
      else {
        // (the call is not folded into onSaved?.(...): without onSaved it would never run)
        const made = store.createTask({ ...patch, ...from });
        onSaved?.(made);
      }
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

  const w = eff.when;
  /** What the title says, in words, so the person sees what will be made before saving. */
  const understood = reads
    ? [
        parsed.day ? relativeDay(lang, parsed.day, today) : "",
        parsed.startMin !== null
          ? `${hhmm(parsed.startMin)}${parsed.endMin !== null ? `–${hhmm(parsed.endMin)}` : ""}`
          : "",
        parsed.repeat !== "none" ? t(REPEAT_KEY[parsed.repeat]) : "",
        parsed.list ? `#${parsed.list}` : "",
        parsed.priority ? t("priorityLabel") : "",
      ].filter(Boolean)
    : [];

  return (
    <Sheet title={task ? t("taskDetails") : t("quickAddTitle")} onClose={onClose} wide>
      <div className="form task-form">
        <div>
          <div className="hl-wrap">
            {/* what the line says is tinted behind the words: dates and times pink, #lists violet, ! red */}
            <div className="hl-back" aria-hidden="true">
              {reads && parsed ? marked(parsed.text, parsed.spans) : null}
            </div>
            <input
              className="field title-field hl-input"
              autoFocus
              value={title}
              aria-label={t("taskTitlePlaceholder")}
              placeholder={t("taskTitlePlaceholder")}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => isEnter(e) && eff.title && save()}
            />
          </div>
          {understood.length > 0 && (
            <div className="understood" aria-live="polite">
              <span>{t("taskWillBe")}</span>
              <b>{eff.title}</b>
              {understood.map((x) => (
                <span className="chip" key={x}>
                  {x}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="two">
          <label>
            <span className="label-s">{t("dateLabel")}</span>
            <input
              className="field"
              type="date"
              value={w.day ?? ""}
              onChange={(e) => editWhen(setDay(w, e.target.value || null))}
            />
          </label>
          <label>
            <span className="label-s">{t("repeatLabel")}</span>
            <select
              className="field"
              value={w.repeat}
              onChange={(e) => editWhen(setRepeat(w, e.target.value as Repeat, today))}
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
              value={hhmm(w.startMin)}
              onChange={(e) => editWhen(setStart(w, toMin(e.target.value), today, remindDefault))}
            />
          </label>
          <label>
            <span className="label-s">{t("endLabel")}</span>
            <input
              className="field"
              type="time"
              disabled={w.startMin === null}
              value={hhmm(w.endMin)}
              onChange={(e) => editWhen(setEnd(w, toMin(e.target.value)))}
            />
          </label>
        </div>
        <label>
          <span className="label-s">{t("webReminderLabel")}</span>
          <select
            className="field"
            disabled={w.startMin === null}
            value={w.remindMin === null ? "none" : String(w.remindMin)}
            onChange={(e) =>
              editWhen(setRemind(w, e.target.value === "none" ? null : Number(e.target.value)))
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
              value={eff.list}
              placeholder={t("listPlaceholder")}
              onChange={(e) => {
                setList(e.target.value);
                setTouched((c) => ({ ...c, list: true }));
              }}
            />
          </label>
          <label>
            <span className="label-s">{t("priorityLabel")}</span>
            <span className="field switch">
              <Icon name="flag" size={16} />
              <span className="grow">{eff.priority ? t("priorityOn") : t("priorityOff")}</span>
              <input
                type="checkbox"
                role="switch"
                aria-label={t("priorityLabel")}
                checked={eff.priority}
                onChange={(e) => {
                  setPriority(e.target.checked);
                  setTouched((c) => ({ ...c, priority: true }));
                }}
              />
            </span>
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
                onKeyDown={(e) => isEnter(e) && addStep()}
              />
              <button className="btn ghost" onClick={addStep} disabled={step.trim() === ""}>
                <Icon name="plus" size={16} />
              </button>
            </div>
          </div>
        )}
        {task && task.repeat !== "none" && <TaskHistory task={task} today={today} />}
        {task?.noteId && noteTitle !== undefined && (
          <a
            className="chip"
            href={`#/note/${task.noteId}${task.itemKey ? `/${task.itemKey}` : ""}`}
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
          <button className="btn" onClick={save} disabled={eff.title === ""}>
            {t("save")}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
