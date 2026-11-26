/** Calendar: a week or a month, and the tasks of the chosen day. */
import { useMemo, useState } from "react";
import { useStore, useT } from "../../mobile/src/store/provider";
import {
  addDays,
  addMonths,
  isDoneOn,
  isOnDay,
  monthGrid,
  weekStart,
} from "../../mobile/src/tasks/dates";
import { longDate, monthName, weekdayShort } from "../../mobile/src/tasks/format";
import { todayGroups } from "../../mobile/src/tasks/groups";
import type { Task } from "../../mobile/src/tasks/model";
import { useTasks } from "../../mobile/src/tasks/use-tasks";
import { TaskLine } from "./checklist";
import { TaskSheet } from "./task-sheet";
import { showToast } from "./toast";
import { Icon } from "./ui";

function tasksOn(tasks: Task[], day: string, today: string): Task[] {
  if (day === today) return todayGroups(tasks, today).flatMap((g) => g.tasks);
  return tasks
    .filter((t) => isOnDay(t, day))
    .sort((a, b) => (a.startMin ?? 1440) - (b.startMin ?? 1440) || a.createdAt - b.createdAt);
}

export function CalendarPage() {
  const { t, lang } = useT();
  const store = useStore();
  const { tasks, today } = useTasks();
  const [dropDay, setDropDay] = useState<string | null>(null);
  // Dropping a task on a day moves it there (a repeating task keeps its repeat in its own sheet).
  const moveTo = (taskId: string, day: string) => {
    const task = tasks.find((x) => x.id === taskId);
    if (!task || task.repeat !== "none" || task.day === day) return;
    const before = task.day;
    store.updateTask(taskId, { day });
    showToast(`${task.title} → ${longDate(lang, day)}`, {
      label: t("undo"),
      run: () => store.updateTask(taskId, { day: before }),
    });
  };
  const [selected, setSelected] = useState(today);
  const [mode, setMode] = useState<"week" | "month">("week");
  const [open, setOpen] = useState<Task | "new" | null>(null);
  const weeks = useMemo(
    () =>
      mode === "week"
        ? [Array.from({ length: 7 }, (_, i) => addDays(weekStart(selected), i))]
        : monthGrid(selected),
    [mode, selected],
  );
  const move = (dir: 1 | -1) =>
    setSelected(mode === "week" ? addDays(selected, dir * 7) : addMonths(selected, dir));
  const dayTasks = tasksOn(tasks, selected, today);
  return (
    <div className="page">
      <div className="hero">
        <div className="grow">
          <div className="sub">{selected.slice(0, 4)}</div>
          <h2 className="title">{monthName(lang, selected)}</h2>
        </div>
        <button
          className="icon-btn round"
          aria-label={mode === "week" ? t("previousWeek") : t("previousMonth")}
          onClick={() => move(-1)}
        >
          <Icon name="chevronLeft" />
        </button>
        <button
          className="icon-btn round"
          aria-label={mode === "week" ? t("nextWeek") : t("nextMonth")}
          onClick={() => move(1)}
        >
          <Icon name="chevron" />
        </button>
      </div>
      <div className="seg">
        <button className={mode === "week" ? "on" : ""} onClick={() => setMode("week")}>
          {t("viewWeek")}
        </button>
        <button className={mode === "month" ? "on" : ""} onClick={() => setMode("month")}>
          {t("viewMonth")}
        </button>
      </div>
      <div className="card cal">
        <div className="cal-week cal-head" aria-hidden>
          {(weeks[0] ?? []).map((d) => (
            <span key={d} className="wd">
              {weekdayShort(lang, d)}
            </span>
          ))}
        </div>
        {weeks.map((week) => (
          <div className="cal-week" key={week[0]}>
            {week.map((d) => {
              const on = d === selected;
              const has = tasks.some((x) => isOnDay(x, d) && !isDoneOn(x, d));
              const dim = mode === "month" && d.slice(0, 7) !== selected.slice(0, 7);
              return (
                <button
                  key={d}
                  className={`cal-day${on ? " on" : ""}${d === today ? " today" : ""}${dim ? " dim" : ""}${dropDay === d ? " drop" : ""}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDropDay(d);
                  }}
                  onDragLeave={() => setDropDay((cur) => (cur === d ? null : cur))}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDropDay(null);
                    const id = e.dataTransfer.getData("text/plain");
                    if (id) moveTo(id, d);
                  }}
                  aria-label={longDate(lang, d)}
                  aria-pressed={on}
                  onClick={() => setSelected(d)}
                >
                  <span className="num">{Number(d.slice(8))}</span>
                  <span className="dot" aria-hidden style={{ opacity: has ? 1 : 0 }} />
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="label" style={{ display: "flex", justifyContent: "space-between" }}>
        <span>{longDate(lang, selected)}</span>
        {selected !== today && (
          <button className="link" onClick={() => setSelected(today)}>
            {t("goToToday")}
          </button>
        )}
      </div>
      {dayTasks.length === 0 ? (
        <div className="empty">
          <div>{t("nothingThisDay")}</div>
        </div>
      ) : (
        <div className="card">
          {dayTasks.map((task) => (
            <TaskLine key={task.id} task={task} today={selected} onOpen={setOpen} source />
          ))}
        </div>
      )}
      <button className="btn ghost" style={{ alignSelf: "center" }} onClick={() => setOpen("new")}>
        <Icon name="plus" size={16} /> {t("addTask")}
      </button>
      {open && (
        <TaskSheet
          task={open === "new" ? undefined : open}
          day={selected}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
