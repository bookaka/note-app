/** Calendar: a week or a month, and the tasks of the chosen day. */
import { useEffect, useMemo, useRef, useState } from "react";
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
import {
  blockPatch,
  clearBlockPatch,
  dayPatch,
  DAY_HOURS,
  layoutBlocks,
  lengthOf,
  resizePatch,
  snap,
} from "../../mobile/src/tasks/blocks";
import { rangeLabel } from "../../mobile/src/tasks/dates";
import { TaskLine } from "./checklist";
import { TaskSheet } from "./task-sheet";
import { showToast } from "./toast";
import { Icon } from "./ui";

const pad = (n: number) => String(n).padStart(2, "0");
const YEARS = { min: 1900, max: 2200 };

/** The same day of another month and year (the last day of that month when it has no such day). */
function inMonth(day: string, year: number, month: number): string {
  const last = new Date(year, month + 1, 0).getDate();
  return `${String(year).padStart(4, "0")}-${pad(month + 1)}-${pad(Math.min(Number(day.slice(8)), last))}`;
}

/** The month and year in the header, as a button that opens a choice of both. */
function MonthYear({ selected, onPick }: { selected: string; onPick: (day: string) => void }) {
  const { t, lang } = useT();
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(Number(selected.slice(0, 4)));
  const [typed, setTyped] = useState(String(year));
  const box = useRef<HTMLDivElement>(null);
  const month = Number(selected.slice(5, 7)) - 1;
  const goYear = (y: number) => {
    const next = Math.min(YEARS.max, Math.max(YEARS.min, y));
    setYear(next);
    setTyped(String(next));
  };
  useEffect(() => {
    if (!open) return;
    const out = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      box.current?.querySelector<HTMLButtonElement>("button.cal-title")?.focus();
    };
    document.addEventListener("pointerdown", out);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", out);
      document.removeEventListener("keydown", key, true);
    };
  }, [open]);
  return (
    <div className="cal-pick" ref={box}>
      <button
        className="cal-title"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={t("pickMonth")}
        onClick={() => {
          goYear(Number(selected.slice(0, 4)));
          setOpen(!open);
        }}
      >
        <span className="grow">
          <span className="sub">{selected.slice(0, 4)}</span>
          <span className="title">{monthName(lang, selected)}</span>
        </span>
        <Icon name="chevronDown" size={18} />
      </button>
      {open && (
        <div className="card cal-popover" role="dialog" aria-label={t("pickMonth")}>
          <div className="cal-year">
            <button
              className="icon-btn"
              aria-label={t("previousYear")}
              onClick={() => goYear(year - 1)}
            >
              <Icon name="chevronLeft" size={18} />
            </button>
            <input
              className="field"
              inputMode="numeric"
              maxLength={4}
              aria-label={t("yearLabel")}
              value={typed}
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, "");
                setTyped(v);
                const n = Number(v);
                if (v.length === 4 && n >= YEARS.min && n <= YEARS.max) setYear(n);
              }}
              onBlur={() => setTyped(String(year))}
              onKeyDown={(e) => {
                if (e.key === "ArrowUp") goYear(year + 1);
                if (e.key === "ArrowDown") goYear(year - 1);
              }}
            />
            <button
              className="icon-btn"
              aria-label={t("nextYear")}
              onClick={() => goYear(year + 1)}
            >
              <Icon name="chevron" size={18} />
            </button>
          </div>
          <div className="cal-months">
            {Array.from({ length: 12 }, (_, m) => (
              <button
                key={m}
                className={`cal-month${m === month && year === Number(selected.slice(0, 4)) ? " on" : ""}`}
                aria-pressed={m === month && year === Number(selected.slice(0, 4))}
                onClick={() => {
                  onPick(inMonth(selected, year, m));
                  setOpen(false);
                }}
              >
                {monthName(lang, `${String(year).padStart(4, "0")}-${pad(m + 1)}-01`)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function tasksOn(tasks: Task[], day: string, today: string): Task[] {
  if (day === today) return todayGroups(tasks, today).flatMap((g) => g.tasks);
  return tasks
    .filter((t) => isOnDay(t, day))
    .sort((a, b) => (a.startMin ?? 1440) - (b.startMin ?? 1440) || a.createdAt - b.createdAt);
}

const HOUR_PX = 56;
const PX_PER_MIN = HOUR_PX / 60;

function clock(min: number, lang: string): string {
  return rangeLabel({ startMin: min, endMin: null } as Task, lang as never);
}

/** A day on a 15-minute grid: drag a task to a time, pull its bottom edge to size it, see overlaps side by side. */
function Schedule({ tasks, day, isToday }: { tasks: Task[]; day: string; isToday: boolean }) {
  const { t, lang } = useT();
  const store = useStore();
  const [over, setOver] = useState<number | "loose" | null>(null);
  const [live, setLive] = useState<{ id: string; endMin: number } | null>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!isToday) return;
    const id = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(id);
  }, [isToday]);
  const gridRef = useRef<HTMLDivElement>(null);
  const draggable = (x: Task) => x.repeat === "none" && x.parentId === null;
  const open = tasks.filter((x) => x.doneDay === null || x.repeat !== "none");
  const loose = open.filter((x) => x.startMin === null && draggable(x));
  const timed = open.filter((x) => x.startMin !== null);
  const startH = Math.min(DAY_HOURS.from, ...timed.map((x) => Math.floor((x.startMin ?? 0) / 60)));
  const endH = Math.max(
    DAY_HOURS.to,
    ...timed.map((x) => Math.floor(((x.startMin ?? 0) + lengthOf(x) - 1) / 60)),
  );
  const hours = Array.from({ length: endH - startH + 1 }, (_, i) => startH + i);
  const endOf = (x: Task) => (live?.id === x.id ? live.endMin : (x.startMin ?? 0) + lengthOf(x));
  const layout = layoutBlocks(
    timed.map((x) => ({ id: x.id, start: x.startMin ?? 0, end: endOf(x) })),
  );
  const minuteAt = (clientY: number) => {
    const r = gridRef.current?.getBoundingClientRect();
    return r ? startH * 60 + (clientY - r.top) / PX_PER_MIN : startH * 60;
  };
  const set = (task: Task, patch: Partial<Task>, message: string) => {
    const before = {
      day: task.day,
      startMin: task.startMin,
      endMin: task.endMin,
      remindMin: task.remindMin,
    };
    store.updateTask(task.id, patch);
    showToast(message, { label: t("undo"), run: () => store.updateTask(task.id, before) });
  };
  const dropOn = (e: React.DragEvent, atMin: number | null) => {
    e.preventDefault();
    setOver(null);
    const task = tasks.find((x) => x.id === e.dataTransfer.getData("text/plain"));
    if (!task || !draggable(task)) return;
    if (atMin === null) set(task, clearBlockPatch, t("blockCleared", { title: task.title }));
    else {
      const patch = { ...blockPatch(task, atMin), ...dayPatch(task, day) };
      set(task, patch, t("blockSet", { title: task.title, time: clock(patch.startMin, lang) }));
    }
  };
  const startResize = (e: React.PointerEvent, x: Task) => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) =>
      setLive({ id: x.id, endMin: (x.startMin ?? 0) + resizeLen(x, minuteAt(ev.clientY)) });
    const resizeLen = (task: Task, at: number) =>
      (resizePatch(task, at).endMin ?? 0) - (task.startMin ?? 0);
    const stop = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", stop);
      setLive(null);
    };
    const up = (ev: PointerEvent) => {
      stop();
      const patch = resizePatch(x, minuteAt(ev.clientY));
      if (patch.endMin !== (x.endMin ?? (x.startMin ?? 0) + lengthOf(x)))
        set(
          x,
          patch,
          t("blockSet", { title: x.title, time: rangeLabel({ ...x, ...patch }, lang) }),
        );
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", stop);
  };
  const chip = (x: Task) => (
    <span
      key={x.id}
      className="block-chip"
      draggable={draggable(x)}
      onDragStart={(e) => e.dataTransfer.setData("text/plain", x.id)}
    >
      {x.title}
    </span>
  );
  const nowMin = now.getHours() * 60 + now.getMinutes();
  return (
    <div className="card schedule" aria-label={t("scheduleTitle")}>
      <div
        className={`unscheduled${over === "loose" ? " drop" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver("loose");
        }}
        onDragLeave={() => setOver(null)}
        onDrop={(e) => dropOn(e, null)}
      >
        <span className="label-s">{t("scheduleLoose")}</span>
        {loose.length === 0 ? <span className="sub">{t("scheduleNoLoose")}</span> : loose.map(chip)}
      </div>
      <div
        className="tgrid"
        ref={gridRef}
        style={{ height: hours.length * HOUR_PX }}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(snap(minuteAt(e.clientY)));
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
        }}
        onDrop={(e) => dropOn(e, minuteAt(e.clientY))}
      >
        {hours.map((h) => (
          <div key={h} className="slot" data-hour={h} style={{ height: HOUR_PX }}>
            <span className="slot-h">{h}:00</span>
          </div>
        ))}
        {typeof over === "number" && (
          <div
            className="drop-line"
            style={{ top: (over - startH * 60) * PX_PER_MIN }}
            data-time={clock(over, lang)}
          />
        )}
        {isToday && nowMin >= startH * 60 && nowMin <= (endH + 1) * 60 && (
          <div
            className="now-line"
            aria-label={t("scheduleNow")}
            style={{ top: (nowMin - startH * 60) * PX_PER_MIN }}
          />
        )}
        {timed.map((x) => {
          const start = x.startMin ?? 0;
          const end = endOf(x);
          const pos = layout.get(x.id) ?? { col: 0, cols: 1 };
          return (
            <div
              key={x.id}
              className="block"
              style={{
                top: (start - startH * 60) * PX_PER_MIN,
                height: Math.max(20, (end - start) * PX_PER_MIN - 2),
                left: `calc(56px + (100% - 56px) * ${pos.col / pos.cols})`,
                width: `calc((100% - 56px) / ${pos.cols} - 4px)`,
              }}
            >
              <span
                className="block-chip timed"
                draggable={draggable(x)}
                onDragStart={(e) => e.dataTransfer.setData("text/plain", x.id)}
              >
                <span className="block-title">{x.title}</span>{" "}
                <small>{rangeLabel({ ...x, endMin: end }, lang)}</small>
              </span>
              {draggable(x) && (
                <span
                  className="block-grip"
                  role="separator"
                  aria-label={t("scheduleResize", { title: x.title })}
                  onPointerDown={(e) => startResize(e, x)}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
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
  const [hours, setHours] = useState(false);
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
      <div className="hero cal-hero">
        <MonthYear selected={selected} onPick={setSelected} />
        <span className="grow" />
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
            <TaskLine
              key={task.id}
              task={task}
              today={selected}
              now={today}
              onOpen={setOpen}
              source
            />
          ))}
        </div>
      )}
      <button
        className="btn ghost"
        style={{ alignSelf: "center" }}
        aria-expanded={hours}
        onClick={() => setHours(!hours)}
      >
        {t("scheduleTitle")}
      </button>
      {hours && <Schedule tasks={dayTasks} day={selected} isToday={selected === today} />}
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
