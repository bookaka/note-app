/**
 * Focus: one task at a time with a timer, kept across reloads. The lengths of a work session and of
 * a rest are the person's to set (25 and 5 minutes to start with), also kept across reloads.
 */
import { useEffect, useMemo, useState } from "react";
import { useStore, useT } from "../../mobile/src/store/provider";
import { isDoneOn, rangeLabel, toDay } from "../../mobile/src/tasks/dates";
import { todayGroups } from "../../mobile/src/tasks/groups";
import { completeTask } from "../../mobile/src/tasks/link";
import { useTasks } from "../../mobile/src/tasks/use-tasks";
import { Icon } from "./ui";

const KEY = "note.focus";
const PLAN_KEY = "note.focus.plan";
const FOCUS_TASK_KEY = "note.focus.task";

/** How long a work session and a rest last, in minutes. */
interface Plan {
  work: number;
  rest: number;
}
const DEFAULT_PLAN: Plan = { work: 25, rest: 5 };
const LIMITS = { work: { min: 1, max: 180 }, rest: { min: 1, max: 60 } } as const;
const PRESETS = { work: [15, 25, 45, 60], rest: [5, 10, 15] } as const;

/** A whole number of minutes inside the limits, or null when the text is not one. */
export function minutesFrom(text: string, kind: keyof Plan): number | null {
  if (!/^\d{1,3}$/.test(text.trim())) return null;
  const n = Number(text);
  return n >= LIMITS[kind].min && n <= LIMITS[kind].max ? n : null;
}

function loadPlan(): Plan {
  try {
    const raw = JSON.parse(localStorage.getItem(PLAN_KEY) ?? "null") as Partial<Plan> | null;
    return {
      work: minutesFrom(String(raw?.work), "work") ?? DEFAULT_PLAN.work,
      rest: minutesFrom(String(raw?.rest), "rest") ?? DEFAULT_PLAN.rest,
    };
  } catch {
    return DEFAULT_PLAN;
  }
}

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

function load(plan: Plan): Timer {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Timer | null;
    if (raw && raw.day === today()) {
      // a saved idle timer never holds more than the current length (the lengths may have changed)
      const full = (raw.mode === "work" ? plan.work : plan.rest) * 60;
      return raw.endsAt === null ? { ...raw, left: Math.min(raw.left, full) } : raw;
    }
  } catch {
    // an unreadable saved timer starts afresh
  }
  return { mode: "work", endsAt: null, left: plan.work * 60, sessions: 0, day: today() };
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
  const [plan, setPlan] = useState<Plan>(loadPlan);
  const [timer, setTimer] = useState<Timer>(() => load(plan));
  const [now, setNow] = useState(Date.now());
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  // a task sent here with the F key goes first (once)
  const [chosen] = useState<string | null>(() => {
    try {
      const id = localStorage.getItem(FOCUS_TASK_KEY);
      localStorage.removeItem(FOCUS_TASK_KEY);
      return id;
    } catch {
      return null;
    }
  });

  const queue = useMemo(
    () =>
      todayGroups(tasks, day)
        .filter((g) => g.key !== "done")
        .flatMap((g) => g.tasks)
        .filter((x) => !isDoneOn(x, day) && !skipped.has(x.id))
        .sort((a, b) => Number(b.id === chosen) - Number(a.id === chosen)),
    [tasks, day, skipped, chosen],
  );
  const current = queue[0];

  const total = (timer.mode === "work" ? plan.work : plan.rest) * 60;
  const left =
    timer.endsAt === null ? timer.left : Math.max(0, Math.ceil((timer.endsAt - now) / 1000));

  useEffect(() => localStorage.setItem(KEY, JSON.stringify(timer)), [timer]);
  useEffect(() => localStorage.setItem(PLAN_KEY, JSON.stringify(plan)), [plan]);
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
      left: (nextMode === "work" ? plan.work : plan.rest) * 60,
      sessions: timer.sessions + (timer.mode === "work" ? 1 : 0),
      day: timer.day,
    });
  }, [left, timer, plan, t]);

  useEffect(() => {
    document.title =
      timer.endsAt !== null
        ? `${fmt(left)} · ${t("webFocusTitle")}`
        : `${t("webFocusTitle")} · calmnote`;
    return () => {
      document.title = "calmnote";
    };
  }, [left, timer.endsAt, t]);

  const toggle = () =>
    setTimer((cur) =>
      cur.endsAt === null
        ? { ...cur, endsAt: Date.now() + cur.left * 1000 }
        : { ...cur, endsAt: null, left: Math.max(1, Math.ceil((cur.endsAt - Date.now()) / 1000)) },
    );
  const reset = () =>
    setTimer((cur) => ({
      ...cur,
      endsAt: null,
      left: (cur.mode === "work" ? plan.work : plan.rest) * 60,
    }));
  const switchMode = () =>
    setTimer((cur) => ({
      ...cur,
      mode: cur.mode === "work" ? "rest" : "work",
      endsAt: null,
      left: (cur.mode === "work" ? plan.rest : plan.work) * 60,
    }));
  /** A new length: kept, and the timer that is waiting for this kind of session starts from it. */
  const setLength = (kind: keyof Plan, minutes: number) => {
    setPlan((cur) => ({ ...cur, [kind]: minutes }));
    setTimer((cur) =>
      cur.endsAt === null && cur.mode === (kind === "work" ? "work" : "rest")
        ? { ...cur, left: minutes * 60 }
        : cur,
    );
  };
  const running = timer.endsAt !== null;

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

      <div className="card focus-plan" role="group" aria-label={t("focusLengths")}>
        <LengthRow
          kind="work"
          label={t("focusLength")}
          value={plan.work}
          disabled={running}
          onChange={(n) => setLength("work", n)}
        />
        <LengthRow
          kind="rest"
          label={t("restLength")}
          value={plan.rest}
          disabled={running}
          onChange={(n) => setLength("rest", n)}
        />
        {running && <div className="sub plan-note">{t("focusLengthsLocked")}</div>}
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

/** The length of one kind of session: a few usual choices, and any whole number of minutes. */
function LengthRow({
  kind,
  label,
  value,
  disabled,
  onChange,
}: {
  kind: keyof Plan;
  label: string;
  value: number;
  disabled: boolean;
  onChange: (minutes: number) => void;
}) {
  const { t } = useT();
  const [text, setText] = useState(String(value));
  // follow the value when a preset is chosen
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = minutesFrom(text, kind);
    if (n === null) setText(String(value));
    else if (n !== value) onChange(n);
  };
  const bad = text !== "" && minutesFrom(text, kind) === null;
  return (
    <div className="plan-row">
      <span className="plan-label">{label}</span>
      <div className="plan-presets">
        {PRESETS[kind].map((m) => (
          <button
            key={m}
            type="button"
            className="chip"
            aria-pressed={value === m}
            disabled={disabled}
            onClick={() => onChange(m)}
          >
            {m}
          </button>
        ))}
      </div>
      <label className="plan-custom">
        <input
          className="field"
          inputMode="numeric"
          maxLength={3}
          value={text}
          disabled={disabled}
          aria-label={`${label}: ${t("customMinutes")}`}
          aria-invalid={bad}
          onChange={(e) => setText(e.target.value.replace(/\D/g, ""))}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && commit()}
        />
        <span>{t("minutesShort")}</span>
      </label>
    </div>
  );
}
