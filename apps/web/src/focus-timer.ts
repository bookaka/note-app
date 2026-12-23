/** The Focus timer as it is kept (localStorage), and its end when another screen is open. */
import { useEffect } from "react";
import { useT } from "../../mobile/src/store/provider";
import { toDay } from "../../mobile/src/tasks/dates";
import { showToast } from "./toast";

const KEY = "note.focus";
const PLAN_KEY = "note.focus.plan";

/** How long a work session and a rest last, in minutes. */
export interface Plan {
  work: number;
  rest: number;
}
const DEFAULT_PLAN: Plan = { work: 25, rest: 5 };
const LIMITS = { work: { min: 1, max: 180 }, rest: { min: 1, max: 60 } } as const;

/** A whole number of minutes inside the limits, or null when the text is not one. */
export function minutesFrom(text: string, kind: keyof Plan): number | null {
  if (!/^\d{1,3}$/.test(text.trim())) return null;
  const n = Number(text);
  return n >= LIMITS[kind].min && n <= LIMITS[kind].max ? n : null;
}

export function loadPlan(): Plan {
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

export const savePlan = (plan: Plan) => localStorage.setItem(PLAN_KEY, JSON.stringify(plan));

export interface Timer {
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

export function loadTimer(plan: Plan): Timer {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Timer | null;
    if (raw && raw.day === today()) {
      // a saved idle timer never holds more than the current length (the lengths may have changed)
      const full = (raw.mode === "work" ? plan.work : plan.rest) * 60;
      return raw.endsAt === null ? { ...raw, left: Math.min(raw.left, full) } : raw;
    }
    // a session that was running at midnight goes on; the count of the day starts again
    if (raw && raw.endsAt !== null && raw.endsAt > Date.now())
      return { ...raw, sessions: 0, day: today() };
  } catch {
    // an unreadable saved timer starts afresh
  }
  return { mode: "work", endsAt: null, left: plan.work * 60, sessions: 0, day: today() };
}

export const saveTimer = (timer: Timer) => localStorage.setItem(KEY, JSON.stringify(timer));

/** The timer after a session ended: the other kind of session, waiting to be started. */
export function afterEnd(timer: Timer, plan: Plan): Timer {
  const mode = timer.mode === "work" ? "rest" : "work";
  return {
    mode,
    endsAt: null,
    left: (mode === "work" ? plan.work : plan.rest) * 60,
    sessions: timer.sessions + (timer.mode === "work" ? 1 : 0),
    day: timer.day,
  };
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

/** Tells that a session ended, with a sound and a notification. */
export function announce(message: string): void {
  chime();
  if (typeof Notification !== "undefined" && Notification.permission === "granted")
    new Notification(message);
}

/** An end that was missed by more than this (the page was closed) is not worth a sound. */
const LATE_MS = 5 * 60_000;

/** Watches the timer while the Focus screen is not open (`away`), so its end is told anywhere. */
export function useFocusAlarm(away: boolean): void {
  const { t } = useT();
  useEffect(() => {
    if (!away) return;
    const check = () => {
      const plan = loadPlan();
      const timer = loadTimer(plan);
      if (timer.endsAt === null || timer.endsAt > Date.now()) return;
      saveTimer(afterEnd(timer, plan));
      if (Date.now() - timer.endsAt > LATE_MS) return;
      const message = timer.mode === "work" ? t("webFocusRest") : t("webFocusBack");
      announce(message);
      showToast(message);
    };
    check();
    const id = setInterval(check, 1000);
    return () => clearInterval(id);
  }, [away, t]);
}
