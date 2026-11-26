/** Focus: one task at a time with a timer (25 minutes of work, 5 of rest), kept across reloads. */
import { useEffect, useMemo, useState } from "react";
import { useStore, useT } from "../../mobile/src/store/provider";
import { isDoneOn, rangeLabel, toDay } from "../../mobile/src/tasks/dates";
import { todayGroups } from "../../mobile/src/tasks/groups";
import { completeTask } from "../../mobile/src/tasks/link";
import { useTasks } from "../../mobile/src/tasks/use-tasks";
import { Icon } from "./ui";

const KEY = "note.focus";
const WORK = 25 * 60;
const REST = 5 * 60;

interface Timer {
  mode: "work" | "rest";
  /** When it ends (ms), or null while paused. */
  endsAt: number | null;
  /** Seconds left while paused. */
  left: number;
  /** Work sessions finished today. */
  sessions: number;
  day: string;
}

const today = () => toDay(new Date());

function load(): Timer {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Timer | null;
    if (raw && raw.day === today()) return raw;
  } catch {
    // an unreadable saved timer starts afresh
  }
  return { mode: "work", endsAt: null, left: WORK, sessions: 0, day: today() };
}

/** A short chime when a session ends (no sound file needed). */
function chime(): void {
  try {
    const ctx = new AudioContext();
    for (const [i, freq] of [660, 880].entries()) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.25);
      g.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + i * 0.25 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.25 + 0.4);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.25);
      o.stop(ctx.currentTime + i * 0.25 + 0.45);
    }
  } catch {
    // no audio in this browser: the notification and the title still tell
  }
}

export function FocusPage() {
  const { t, lang } = useT();
  const store = useStore();
  const { tasks, today: day } = useTasks();
  const [timer, setTimer] = useState<Timer>(load);
  const [now, setNow] = useState(Date.now());
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());

  const queue = useMemo(
    () =>
      todayGroups(tasks, day)
        .filter((g) => g.key !== "done")
        .flatMap((g) => g.tasks)
        .filter((x) => !isDoneOn(x, day) && !skipped.has(x.id)),
    [tasks, day, skipped],
  );
  const current = queue[0];

  const total = timer.mode === "work" ? WORK : REST;
  const left =
    timer.endsAt === null ? timer.left : Math.max(0, Math.ceil((timer.endsAt - now) / 1000));

  useEffect(() => localStorage.setItem(KEY, JSON.stringify(timer)), [timer]);
  useEffect(() => {
    if (timer.endsAt === null) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [timer.endsAt]);

  // The session ends: a chime and a notification, then the other kind of session waits to start.
  useEffect(() => {
    if (timer.endsAt === null || left > 0) return;
    chime();
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      new Notification(timer.mode === "work" ? t("webFocusRest") : t("webFocusBack"));
    }
    const nextMode = timer.mode === "work" ? "rest" : "work";
    setTimer({
      mode: nextMode,
      endsAt: null,
      left: nextMode === "work" ? WORK : REST,
      sessions: timer.sessions + (timer.mode === "work" ? 1 : 0),
      day: timer.day,
    });
  }, [left, timer, t]);

  useEffect(() => {
    document.title =
      timer.endsAt !== null
        ? `${fmt(left)} · ${t("webFocusTitle")}`
        : `${t("webFocusTitle")} · Notes`;
    return () => {
      document.title = "Notes";
    };
  }, [left, timer.endsAt, t]);

  const toggle = () =>
    setTimer((cur) =>
      cur.endsAt === null
        ? { ...cur, endsAt: Date.now() + cur.left * 1000 }
        : { ...cur, endsAt: null, left: Math.max(1, Math.ceil((cur.endsAt - Date.now()) / 1000)) },
    );
  const reset = () =>
    setTimer((cur) => ({ ...cur, endsAt: null, left: cur.mode === "work" ? WORK : REST }));
  const switchMode = () =>
    setTimer((cur) => ({
      ...cur,
      mode: cur.mode === "work" ? "rest" : "work",
      endsAt: null,
      left: cur.mode === "work" ? REST : WORK,
    }));

  const r = 120;
  const c = 2 * Math.PI * r;
  const progress = 1 - left / total;
  return (
    <div className="page focus">
      <h2 className="title">{t("webFocusTitle")}</h2>
      <div className="focus-ring" role="timer" aria-live="off">
        <svg width="280" height="280" viewBox="0 0 280 280">
          <circle cx="140" cy="140" r={r} fill="none" stroke="var(--fill)" strokeWidth="12" />
          <circle
            cx="140"
            cy="140"
            r={r}
            fill="none"
            stroke={timer.mode === "work" ? "var(--accent)" : "var(--success)"}
            strokeWidth="12"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - progress)}
            transform="rotate(-90 140 140)"
          />
        </svg>
        <div className="focus-time">
          <b>{fmt(left)}</b>
          <span className="sub">
            {timer.mode === "work" ? t("webFocusWork") : t("webFocusRestLabel")}
          </span>
        </div>
      </div>
      <div className="focus-controls">
        <button className="btn big" onClick={toggle}>
          <Icon name={timer.endsAt === null ? "clock" : "x"} size={18} />{" "}
          {timer.endsAt === null ? t("webFocusStart") : t("webFocusPause")}
        </button>
        <button className="btn ghost big" onClick={reset}>
          {t("webFocusReset")}
        </button>
        <button className="btn ghost big" onClick={switchMode}>
          {timer.mode === "work" ? t("webFocusRestLabel") : t("webFocusWork")}
        </button>
      </div>
      <div className="sub" style={{ textAlign: "center" }}>
        {t("webFocusSessions", { n: timer.sessions })}
      </div>

      <div className="card focus-task">
        {current ? (
          <>
            <div className="row">
              <span className="grow">
                <span className="meta">{t("webFocusNow")}</span>
                <span className="name" style={{ fontSize: 18 }}>
                  {current.title}
                </span>
                {rangeLabel(current, lang) && (
                  <span className="meta" style={{ color: "var(--accent)" }}>
                    {rangeLabel(current, lang)}
                  </span>
                )}
              </span>
              <button className="btn" onClick={() => completeTask(store, current, true, day)}>
                <Icon name="check" size={16} /> {t("actionDone")}
              </button>
              <button
                className="btn ghost"
                onClick={() => setSkipped(new Set([...skipped, current.id]))}
              >
                {t("webFocusSkip")}
              </button>
            </div>
            {queue.length > 1 && (
              <div className="row">
                <span className="grow meta">{t("webFocusNext", { title: queue[1]!.title })}</span>
              </div>
            )}
          </>
        ) : (
          <div className="row">
            <span className="grow">{t("allDoneToday")}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function fmt(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
