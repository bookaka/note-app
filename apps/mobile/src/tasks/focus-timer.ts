/** The focus countdown: it is told when it ends, so it stays right while the app is in the background. */

import type { ReminderEntry } from "../reminders";

/** Whole seconds left until `endsAt` (never below 0). */
export function secondsLeft(endsAt: number, now: number): number {
  return Math.max(0, Math.ceil((endsAt - now) / 1000));
}

/** "25:00", "04:07": minutes and seconds, minutes growing past 59 when needed. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** The lengths offered for a session, in minutes. */
export const SESSION_CHOICES = [15, 25, 50] as const;
export const DEFAULT_SESSION = 25;

/** A focus session on a task as the phone keeps it, so it goes on when the screen is left. */
export interface FocusSession {
  taskId: string;
  /** The length chosen, in minutes. */
  minutes: number;
  /** When it ends (ms), or null while paused. */
  endsAt: number | null;
  /** Seconds left while paused. */
  left: number;
}

/** A session that ended longer ago than this is over: opening Focus again starts afresh. */
export const FOCUS_KEPT_MS = 30 * 60_000;

/** The kept session, or null when there is none, it is damaged, or it ended a while ago. */
export function readSession(raw: string | null, now: number): FocusSession | null {
  if (!raw) return null;
  let v: Partial<FocusSession> | null;
  try {
    v = JSON.parse(raw) as Partial<FocusSession> | null;
  } catch {
    return null;
  }
  if (!v || typeof v.taskId !== "string" || v.taskId === "") return null;
  if (!Number.isFinite(v.minutes) || !Number.isFinite(v.left)) return null;
  if (v.endsAt !== null && !Number.isFinite(v.endsAt)) return null;
  const s = v as FocusSession;
  return s.endsAt !== null && now - s.endsAt > FOCUS_KEPT_MS ? null : s;
}

/** The id its notification carries; a new end time makes a new one. */
export const FOCUS_ID = "focus:";

/** The notification a running session wants at its end (none while paused, or once it is over). */
export function focusReminder(
  session: FocusSession | null,
  title: string,
  body: string,
  now: number,
): ReminderEntry[] {
  if (!session || session.endsAt === null || session.endsAt <= now) return [];
  return [
    {
      id: `${FOCUS_ID}${session.taskId}:${session.endsAt}`,
      noteId: "",
      at: session.endsAt,
      repeat: "none",
      title,
      body,
    },
  ];
}

/** The task of a focus notification that was tapped, or null when it is another kind. */
export function focusTaskOf(reminderId: unknown): string | null {
  if (typeof reminderId !== "string" || !reminderId.startsWith(FOCUS_ID)) return null;
  return reminderId.slice(FOCUS_ID.length).split(":")[0] || null;
}
