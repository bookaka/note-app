/** Checklist: today's tasks with a progress ring, the next task, quick add and the three views. */
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import { planChoices, shouldAutoPlan } from "../../mobile/src/tasks/plan";
import { addDays, isDoneOn, rangeLabel, timeLabel } from "../../mobile/src/tasks/dates";
import { longDate, relativeDay, startsIn } from "../../mobile/src/tasks/format";
import {
  counts as countTasks,
  nextToday,
  noDateGroups,
  progress,
  todayGroups,
  upcomingGroups,
  type Filter,
  type Group,
} from "../../mobile/src/tasks/groups";
import { completeTask } from "../../mobile/src/tasks/link";
import type { Task } from "../../mobile/src/tasks/model";
import { useTasks } from "../../mobile/src/tasks/use-tasks";
import { GettingStarted } from "./getting-started";
import { dialogOpen, go } from "./ui";
import { useSession } from "./sync";
import { openNewNote } from "./new-note";
import { TaskSheet } from "./task-sheet";
import { TriageSheet } from "./triage";
import { DaySheet } from "./day-sheet";
import { showToast } from "./toast";
import { Icon } from "./ui";

/** "Good morning", by the hour. */
function greeting(t: (key: "greetMorning" | "greetAfternoon" | "greetEvening") => string): string {
  const h = new Date().getHours();
  return t(h < 12 ? "greetMorning" : h < 18 ? "greetAfternoon" : "greetEvening");
}

/** The task the Focus page should start with (set by the F key on a task). */
export const FOCUS_TASK_KEY = "note.focus.task";

const DONE_SHOWN = 5;

export function Ring({ done, total }: { done: number; total: number }) {
  const { t } = useT();
  // everything done: the ring becomes a pink tick
  if (total > 0 && done === total) {
    return (
      <div
        className="ring ring-done"
        role="progressbar"
        aria-label={t("progressToday", { done, total })}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
      >
        <Icon name="check" size={34} />
      </div>
    );
  }
  const r = 31;
  const c = 2 * Math.PI * r;
  const f = total === 0 ? 0 : done / total;
  return (
    <div
      className="ring"
      role="progressbar"
      aria-label={t("progressToday", { done, total })}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
    >
      <svg width="74" height="74" viewBox="0 0 74 74">
        <circle cx="37" cy="37" r={r} fill="none" stroke="var(--fill)" strokeWidth="7" />
        <circle
          cx="37"
          cy="37"
          r={r}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - f)}
          transform="rotate(-90 37 37)"
        />
      </svg>
      <b>
        {done}/{total}
      </b>
    </div>
  );
}

export interface LineExtras {
  /** Selecting several: the tick becomes a checkbox that picks the task. */
  select?: { active: boolean; picked: boolean; toggle: () => void };
  /** Dragging to a new place among the tasks without a time. */
  drag?: { onDrop: (draggedId: string) => void };
  /** The real today, when the row is shown for another day (`today`, in the calendar). */
  now?: string;
  /** The row can be picked up and dropped somewhere else (a day in the calendar). */
  source?: boolean;
}

export function TaskLine({
  task,
  today,
  now = today,
  onOpen,
  select,
  drag,
  source,
}: {
  task: Task;
  today: string;
  onOpen: (t: Task) => void;
} & LineExtras) {
  const [over, setOver] = useState(false);
  const store = useStore();
  const { t, lang } = useT();
  const done = isDoneOn(task, today);
  const overdue = task.repeat === "none" && task.day !== null && task.day < today && !done;
  const steps = store.subtasksOf(task.id);
  const stepsDone = steps.filter((s) => s.doneDay !== null).length;
  const time = rangeLabel(task, lang);
  const day = task.day !== null && overdue ? relativeDay(lang, task.day, today) : "";
  const picking = select?.active === true;
  const shown = picking ? select.picked : done;
  return (
    <div
      className={`row${over ? " drop-over" : ""}${picking && select.picked ? " picked" : ""}`}
      data-task-id={task.id}
      draggable={(drag !== undefined || source === true) && !picking}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", task.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragOver={(e) => {
        if (!drag) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const id = e.dataTransfer.getData("text/plain");
        if (drag && id && id !== task.id) {
          e.preventDefault();
          drag.onDrop(id);
        }
      }}
    >
      <button
        className={`tick${shown ? " done" : ""}${overdue && !picking ? " late" : ""}`}
        aria-label={task.title}
        aria-pressed={shown}
        onClick={() =>
          picking
            ? select.toggle()
            : completeTask(store, task, !done, task.repeat === "none" ? now : today)
        }
      >
        {shown ? <Icon name="check" size={14} /> : null}
      </button>
      <button
        className="row-open grow"
        onClick={() => (picking ? select.toggle() : onOpen(task))}
        onContextMenu={(e) => {
          if (select && !picking) {
            e.preventDefault();
            select.toggle();
          }
        }}
      >
        <div className={`name${done ? " done-text" : ""}`}>{task.title}</div>
        <div className="meta-line">
          {(day || time) && (
            <span style={{ color: overdue ? "var(--danger)" : "var(--accent)", fontWeight: 600 }}>
              {[day, time].filter(Boolean).join(", ")}
            </span>
          )}
          {task.remindMin !== null && !done && (
            <span>
              <Icon name="clock" size={12} />{" "}
              {task.remindMin === 0 ? t("remindAtStart") : `${task.remindMin}′`}
            </span>
          )}
          {task.repeat !== "none" && <Icon name="repeat" size={12} />}
          {steps.length > 0 && (
            <span>
              ☑ {stepsDone}/{steps.length}
            </span>
          )}
          {task.list && <span>{task.list}</span>}
        </div>
      </button>
      {!picking && !done && (
        <span className="row-acts">
          <button
            className="icon-btn"
            aria-label={t("rowFocus", { title: task.title })}
            title={t("rowFocus", { title: task.title })}
            onClick={() => focusOn(task.id)}
          >
            <Icon name="clock" size={16} />
          </button>
          {task.repeat === "none" && task.day !== addDays(now, 1) && (
            <button
              className="icon-btn"
              aria-label={t("rowTomorrow", { title: task.title })}
              title={t("rowTomorrow", { title: task.title })}
              onClick={() => toTomorrow(store, task, now, t)}
            >
              <Icon name="calendar" size={16} />
            </button>
          )}
        </span>
      )}
      {task.priority && !done && (
        <span style={{ color: "var(--warn)" }}>
          <Icon name="flag" size={16} />
        </span>
      )}
    </div>
  );
}

/** Focus on one task: the Focus page starts with it. */
function focusOn(id: string): void {
  try {
    localStorage.setItem(FOCUS_TASK_KEY, id);
  } catch {
    // without storage the Focus page just starts with the first task
  }
  go("#/focus");
}

/** Moves one task to tomorrow, with Undo in the message. */
function toTomorrow(
  store: ReturnType<typeof useStore>,
  task: Task,
  today: string,
  t: ReturnType<typeof useT>["t"],
): void {
  const before = task.day;
  store.updateTask(task.id, { day: addDays(today, 1) });
  showToast(t("movedToTomorrow", { n: 1 }), {
    label: t("undo"),
    run: () => store.updateTask(task.id, { day: before }),
  });
}

/** Anything in the app can ask the Checklist to open its New task dialog (the T key, the palette). */
const NEW_TASK = "note:new-task";
let checklistShown = false;
let newTaskWaiting = false;
export const openNewTask = () => {
  // asked from another screen: the dialog opens as soon as the Checklist is on screen
  if (checklistShown) window.dispatchEvent(new Event(NEW_TASK));
  else newTaskWaiting = true;
};

export function ChecklistPage() {
  const { t, lang } = useT();
  const store = useStore();
  const { tasks: all, today, nowMin } = useTasks();
  const { email } = useSession();
  const [filter, setFilter] = useState<Filter>("today");
  const [list, setList] = useState<string | null>(null);
  const [open, setOpen] = useState<Task | "new" | null>(null);
  /** Words the New task dialog starts with (from the suggestions of an empty day). */
  const [seed, setSeed] = useState("");
  useEffect(() => {
    const on = () => {
      setSeed("");
      setOpen("new");
    };
    window.addEventListener(NEW_TASK, on);
    checklistShown = true;
    if (newTaskWaiting) {
      newTaskWaiting = false;
      on();
    }
    return () => {
      checklistShown = false;
      window.removeEventListener(NEW_TASK, on);
    };
  }, []);
  const [triage, setTriage] = useState<Task[] | null>(null);
  const [showAllDone, setShowAllDone] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  // Several tasks are picked with a right-click (or Ctrl-click); there is no separate mode button.
  const selecting = picked.size > 0;
  const clearSelection = () => setPicked(new Set());
  const toggle = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  // another view is another list: what was picked in the last one is not on screen now
  useEffect(() => clearSelection(), [filter, list]);
  useEffect(() => {
    if (!selecting) return;
    const on = (e: KeyboardEvent) => e.key === "Escape" && !dialogOpen() && clearSelection();
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [selecting]);
  const lists = useMemo(() => [...new Set(all.map((x) => x.list).filter(Boolean))].sort(), [all]);
  const activeList = list !== null && lists.includes(list) ? list : null;
  const tasks = useMemo(
    () => (activeList === null ? all : all.filter((x) => x.list === activeList)),
    [all, activeList],
  );
  const groups: Group[] = useMemo(
    () =>
      filter === "today"
        ? todayGroups(tasks, today)
        : filter === "upcoming"
          ? upcomingGroups(tasks, today)
          : noDateGroups(tasks),
    [tasks, today, filter],
  );
  const counts = countTasks(tasks, today);
  const prog = progress(tasks, today);
  // Everything done: the rest card pops in, once per day.
  const celebrated = useStoreQuery((x) => x.getSetting("celebrated"));
  const allDone = filter === "today" && prog.total > 0 && prog.done === prog.total;
  const firstCelebration = allDone && celebrated !== today;
  const popped = useRef(false);
  if (firstCelebration) popped.current = true;
  useEffect(() => {
    if (firstCelebration) store.setSetting("celebrated", today);
  }, [firstCelebration, today, store]);
  // The first time the Checklist is seen on a day, the plan opens by itself (once; Settings turns it off).
  const autoPlan = useStoreQuery((s) => s.getSetting("planAuto"));
  const lastPlanned = useStoreQuery((s) => s.getSetting("lastPlanned"));
  const choices = planChoices(tasks, today);
  useEffect(() => {
    const now = new Date();
    if (
      shouldAutoPlan({
        setting: autoPlan,
        lastPlanned,
        today,
        nowMin: now.getHours() * 60 + now.getMinutes(),
        choices,
      })
    ) {
      store.setSetting("lastPlanned", today);
      go("#/plan");
    }
    // when the Checklist is first seen on a day; not when tasks are added later
  }, [today, autoPlan, lastPlanned]);
  const next = nextToday(tasks, today, nowMin);
  const wait = startsIn((next?.startMin ?? nowMin) - nowMin);
  const unfinished = useMemo(
    () =>
      todayGroups(tasks, today)
        .filter((g) => g.key !== "overdue" && g.key !== "done")
        .flatMap((g) => g.tasks)
        .filter((x) => x.repeat === "none"),
    [tasks, today],
  );
  // Selecting several (right-click or the tick while selecting): done, tomorrow, delete, order.
  const pickedTasks = () => all.filter((x) => picked.has(x.id));
  const doneAll = () => {
    // one that was done already stays out of it, so Undo does not open it again
    const list = pickedTasks().filter((x) => !isDoneOn(x, today));
    for (const x of list) completeTask(store, x, true, today);
    clearSelection();
    showToast(t("markedDone", { n: list.length }), {
      label: t("undo"),
      run: () => {
        for (const x of list) completeTask(store, x, false, today);
      },
    });
  };
  /** Moves tasks to a day; the message offers Undo, which puts each one back on its own day. */
  const moveAll = (list: Task[], day: string, key: "movedToTomorrow" | "movedToToday") => {
    const before = list.map((x) => ({ id: x.id, day: x.day }));
    for (const b of before) store.updateTask(b.id, { day });
    showToast(t(key, { n: before.length }), {
      label: t("undo"),
      run: () => {
        for (const b of before) store.updateTask(b.id, { day: b.day });
      },
    });
  };
  // The card of tasks from earlier: all of them to a day, or folded away until tomorrow.
  const earlierHidden = useStoreQuery((s) => s.getSetting("earlierHidden")) === today;
  const [toDay, setToDay] = useState<Task[] | null>(null);
  const moveAllTo = (list: Task[], day: string) => {
    const before = list.map((x) => ({ id: x.id, day: x.day }));
    for (const b of before) store.updateTask(b.id, { day });
    showToast(t("movedToDay", { n: before.length, day: relativeDay(lang, day, today) }), {
      label: t("undo"),
      run: () => {
        for (const b of before) store.updateTask(b.id, { day: b.day });
      },
    });
  };
  /** Lets tasks go (they are deleted; Undo brings them and their steps back). */
  const letGo = (list: Task[]) => {
    const gone = list.map((x) => ({ task: x, steps: store.subtasksOf(x.id) }));
    for (const g of gone) store.deleteTask(g.task.id);
    showToast(t("letGone", { n: gone.length }), {
      label: t("undo"),
      run: () => {
        for (const g of gone) {
          store.restoreTask(g.task);
          for (const st of g.steps) store.restoreTask(st);
        }
      },
    });
  };
  const tomorrowAll = () => {
    moveAll(pickedTasks(), addDays(today, 1), "movedToTomorrow");
    clearSelection();
  };
  const deleteAll = () => {
    const gone = pickedTasks().map((x) => ({ task: x, steps: store.subtasksOf(x.id) }));
    for (const g of gone) store.deleteTask(g.task.id);
    clearSelection();
    showToast(t("tasksDeleted", { n: gone.length }), {
      label: t("undo"),
      run: () => {
        for (const g of gone) {
          store.restoreTask(g.task);
          for (const st of g.steps) store.restoreTask(st);
        }
      },
    });
  };
  // Tasks without a time can be put in any order: by dragging, or with the arrows for one picked task.
  const untimed = (g: Group) => g.tasks.filter((x) => x.startMin === null);
  const dropOn = (g: Group, draggedId: string, targetId: string) => {
    const ids = untimed(g).map((x) => x.id);
    const from = ids.indexOf(draggedId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]!);
    store.reorderTasks(ids);
  };
  const lone = picked.size === 1 ? all.find((x) => picked.has(x.id)) : undefined;
  const neighbours =
    lone && lone.startMin === null
      ? untimed(
          groups.find((g) => g.tasks.some((x) => x.id === lone.id)) ??
            ({ key: "", tasks: [] } as never),
        )
      : [];
  const shift = (by: -1 | 1) => {
    if (!lone) return;
    const ids = neighbours.map((x) => x.id);
    const i = ids.indexOf(lone.id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    store.reorderTasks(ids);
  };
  const labels: Record<string, string> = {
    overdue: t("groupOverdue"),
    anytime: t("groupAnytime"),
    morning: t("groupMorning"),
    afternoon: t("groupAfternoon"),
    evening: t("groupEvening"),
    done: t("groupDone"),
    nodate: t("groupNoDate"),
  };
  /** The day a new task starts on: where the person is looking (today, tomorrow, or no day). */
  const startDay = filter === "nodate" ? null : filter === "upcoming" ? addDays(today, 1) : today;
  /** After the New task dialog saved one: show where it went, with Undo. */
  const created = (task: Task) => {
    const landed: Filter = task.day === null ? "nodate" : task.day <= today ? "today" : "upcoming";
    setFilter(landed);
    const where = task.day === null ? t("groupNoDate") : relativeDay(lang, task.day, today);
    showToast(t("webAdded", { where }), {
      label: t("undo"),
      run: () => store.deleteTask(task.id),
    });
  };
  /** One task deleted from the keyboard; the message offers Undo, which brings it and its steps back. */
  const deleteOne = (id: string) => {
    const task = all.find((x) => x.id === id);
    if (!task) return;
    const steps = store.subtasksOf(id);
    store.deleteTask(id);
    showToast(t("taskDeleted"), {
      label: t("undo"),
      run: () => {
        store.restoreTask(task);
        for (const st of steps) store.restoreTask(st);
      },
    });
  };
  /**
   * The list from the keyboard: the arrows move between tasks, Delete removes the one that has the
   * focus (Undo in the message), and Space or Enter on the circle ticks it, as buttons do.
   */
  const listKeys = (e: React.KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (selecting || e.altKey || e.ctrlKey || e.metaKey) return;
    if (!target.matches("button.tick, button.row-open")) return;
    const row = target.closest<HTMLElement>(".row");
    if (!row) return;
    const ticks = [...e.currentTarget.querySelectorAll<HTMLElement>(".row button.tick")];
    const at = ticks.indexOf(row.querySelector<HTMLElement>("button.tick")!);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      ticks[at + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
    } else if ((e.key === "f" || e.key === "F") && row.dataset.taskId) {
      // Focus on this task: the Focus page starts with it
      e.preventDefault();
      e.stopPropagation();
      focusOn(row.dataset.taskId);
    } else if (
      (e.key === "d" || e.key === "D" || e.key === "t" || e.key === "T") &&
      row.dataset.taskId
    ) {
      // D: done (or not done again), T: tomorrow. Handled here so the global T (new task) stays out.
      e.preventDefault();
      e.stopPropagation();
      const task = all.find((x) => x.id === row.dataset.taskId);
      if (!task) return;
      if (e.key.toLowerCase() === "d") completeTask(store, task, !isDoneOn(task, today), today);
      else if (task.repeat === "none") toTomorrow(store, task, today, t);
    } else if ((e.key === "Delete" || e.key === "Backspace") && row.dataset.taskId) {
      e.preventDefault();
      const nextFocus = ticks[at + 1] ?? ticks[at - 1];
      const label = nextFocus?.getAttribute("aria-label");
      deleteOne(row.dataset.taskId);
      // the list re-draws without the task: put the focus on its neighbour, so typing can go on
      requestAnimationFrame(() => {
        const again = [...document.querySelectorAll<HTMLElement>(".row button.tick")].find(
          (b) => b.getAttribute("aria-label") === label,
        );
        again?.focus();
      });
    }
  };
  return (
    <div className="page" onKeyDown={listKeys}>
      <div className="hero day-hero">
        {prog.total > 0 && <Ring done={prog.done} total={prog.total} />}
        <div className="grow">
          <div className="sub">
            {prog.total === 0 ? `${greeting(t)} · ` : ""}
            {longDate(lang, today)}
          </div>
          <h2 className="title">{t("checklistTitle")}</h2>
          <div className="sub">
            {prog.total - prog.done > 0
              ? t("leftToday", { n: prog.total - prog.done })
              : prog.total > 0
                ? t("allDoneToday")
                : ""}
          </div>
        </div>
        <a className="btn ghost" href="#/plan">
          {t("planMyDay")}
        </a>
        {prog.total > 0 && (
          <a className="btn ghost" href="#/review">
            {t("reviewLink")}
          </a>
        )}
        <button
          className="btn"
          onClick={() => {
            setSeed("");
            setOpen("new");
          }}
        >
          <Icon name="plus" size={16} /> {t("quickAddTitle")}
        </button>
      </div>

      {selecting && (
        <div className="card banner select-bar" role="toolbar" aria-label={t("selecting")}>
          <b className="grow">{t("selectedCount", { n: picked.size })}</b>
          {lone && neighbours.length > 1 && (
            <>
              <button className="icon-btn" aria-label={t("moveUp")} onClick={() => shift(-1)}>
                <Icon name="arrowUp" size={18} />
              </button>
              <button className="icon-btn" aria-label={t("moveDown")} onClick={() => shift(1)}>
                <Icon name="arrowDown" size={18} />
              </button>
            </>
          )}
          <button className="btn ghost small" onClick={doneAll}>
            {t("actionDone")}
          </button>
          <button className="btn ghost small" onClick={tomorrowAll}>
            {t("moveToTomorrow")}
          </button>
          <button className="btn danger small" onClick={deleteAll}>
            {t("deleteTask")}
          </button>
          <button className="icon-btn" aria-label={t("cancel")} onClick={clearSelection}>
            <Icon name="x" size={18} />
          </button>
        </div>
      )}

      {filter === "today" && next?.startMin != null && (
        <button className="card next" onClick={() => setOpen(next)}>
          <span className="next-icon">
            <Icon name="clock" />
          </span>
          <span className="grow">
            <span className="meta" style={{ color: "var(--accent)", fontWeight: 600 }}>
              {t("nextUp", { time: timeLabel(next.startMin, lang) })}
            </span>
            <span className="name" style={{ display: "block" }}>
              {next.title}
            </span>
            <span className="meta">{t(wait.key, wait.vars)}</span>
          </span>
          <Icon name="chevron" size={18} />
        </button>
      )}

      <div className="seg" role="tablist">
        {(["today", "upcoming", "nodate"] as const).map((f) => (
          <button
            key={f}
            role="tab"
            aria-selected={filter === f}
            className={filter === f ? "on" : ""}
            onClick={() => setFilter(f)}
          >
            {t(
              f === "today" ? "filterToday" : f === "upcoming" ? "filterUpcoming" : "filterNoDate",
            )}{" "}
            · {counts[f]}
          </button>
        ))}
      </div>
      {lists.length > 0 && (
        <div className="chips">
          <button
            className={`chip${activeList === null ? " on" : ""}`}
            onClick={() => setList(null)}
          >
            {t("allLists")}
          </button>
          {lists.map((l) => (
            <button
              key={l}
              className={`chip${activeList === l ? " on" : ""}`}
              onClick={() => setList(l)}
            >
              {l}
            </button>
          ))}
        </div>
      )}

      {filter === "today" && new Date().getHours() >= 18 && unfinished.length > 0 && (
        <div className="card banner">
          <Icon name="moon" />
          <span className="grow">{t("unfinishedTonight", { n: unfinished.length })}</span>
          <button
            className="btn ghost small"
            onClick={() => moveAll(unfinished, addDays(today, 1), "movedToTomorrow")}
          >
            {t("moveToTomorrow")}
          </button>
        </div>
      )}

      <GettingStarted
        tasks={all}
        signedIn={email !== null}
        onAddTask={openNewTask}
        onNewNote={() => {
          openNewNote(store);
        }}
      />

      {allDone && (
        <div className={`card rest-card${popped.current ? " pop" : ""}`}>
          <b>{t("restTitle")}</b>
          <span className="sub">{t("restText", { n: prog.done })}</span>
        </div>
      )}
      {groups.length === 0 && !(filter === "today" && prog.total > 0) && (
        <div className="empty">
          <img className="empty-logo" src="icon.svg" alt="" width={72} height={72} />
          <div>
            {filter === "today"
              ? t("dayClearTitle")
              : filter === "upcoming"
                ? t("emptyUpcoming")
                : t("emptyNoDate")}
          </div>
          {filter === "today" && <span className="sub">{t("dayClearText")}</span>}
          <div className="suggest">
            {(lang === "vi"
              ? ["Họp nhóm 9h-10h", "Đọc sách 30 phút 20h", "Gọi điện cho mẹ ngày mai"]
              : ["Team meeting 9-10am", "Read 30 minutes 8pm", "Call mom tomorrow"]
            ).map((x) => (
              <button
                key={x}
                onClick={() => {
                  setSeed(x);
                  setOpen("new");
                }}
              >
                {x}
              </button>
            ))}
          </div>
        </div>
      )}
      {groups.map((g) => (
        <section key={g.key}>
          {g.key === "overdue" && earlierHidden ? (
            <button
              className="label earlier-show"
              onClick={() => store.setSetting("earlierHidden", "")}
            >
              {t("earlierTitle", { n: g.tasks.length })} <b>{t("earlierShow")}</b>
            </button>
          ) : g.key === "overdue" ? (
            <div className="earlier" role="group" aria-label={labels.overdue}>
              <div className="grow">
                <b>{t("earlierTitle", { n: g.tasks.length })}</b>
                <span className="sub">{t("earlierText")}</span>
              </div>
              <button className="btn small" onClick={() => moveAll(g.tasks, today, "movedToToday")}>
                {t("moveToToday")}
              </button>
              <button className="btn ghost small" onClick={() => setTriage(g.tasks)}>
                {t("webTriageButton")}
              </button>
              <button className="btn ghost small" onClick={() => setToDay(g.tasks)}>
                {t("pickDay")}
              </button>
              <button className="btn ghost small" onClick={() => letGo(g.tasks)}>
                {t("letGo")}
              </button>
              <button
                className="icon-btn"
                aria-label={t("earlierHide")}
                title={t("earlierHide")}
                onClick={() => store.setSetting("earlierHidden", today)}
              >
                <Icon name="x" size={18} />
              </button>
            </div>
          ) : (
            <div className="label">
              {g.key.startsWith("day:")
                ? relativeDay(lang, g.key.slice(4), today)
                : (labels[g.key] ?? g.key)}
            </div>
          )}
          <div className="card" hidden={g.key === "overdue" && earlierHidden}>
            {(g.key === "done" && !showAllDone && g.tasks.length > DONE_SHOWN
              ? g.tasks.slice(0, DONE_SHOWN)
              : g.tasks
            ).map((task) => (
              <TaskLine
                key={task.id}
                task={task}
                today={today}
                onOpen={setOpen}
                select={{
                  active: selecting,
                  picked: picked.has(task.id),
                  toggle: () => toggle(task.id),
                }}
                drag={
                  task.startMin === null && g.key !== "done"
                    ? { onDrop: (id) => dropOn(g, id, task.id) }
                    : undefined
                }
              />
            ))}
            {g.key === "done" && g.tasks.length > DONE_SHOWN && (
              <button className="btn ghost small" onClick={() => setShowAllDone((v) => !v)}>
                {showAllDone ? t("doneShowLess") : t("doneShowAll", { n: g.tasks.length })}
              </button>
            )}
          </div>
        </section>
      ))}
      {toDay && (
        <DaySheet
          today={today}
          first={today}
          onPick={(day) => moveAllTo(toDay, day)}
          onClose={() => setToDay(null)}
        />
      )}
      {triage && <TriageSheet tasks={triage} today={today} onClose={() => setTriage(null)} />}
      {open && (
        <TaskSheet
          task={open === "new" ? undefined : open}
          day={startDay}
          initialTitle={open === "new" ? seed : undefined}
          onSaved={created}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
