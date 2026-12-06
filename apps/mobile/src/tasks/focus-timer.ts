/** The focus countdown: it is told when it ends, so it stays right while the app is in the background. */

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
