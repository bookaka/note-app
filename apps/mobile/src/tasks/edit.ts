/**
 * Editing the "when" of a task (P14), as pure steps the sheets call. They keep the fields
 * consistent the way the server needs: a time needs a day, an end needs a start and comes later, a
 * reminder needs a start.
 */
import { DEFAULT_REMIND, type Repeat } from "./model";

export interface TimeValue {
  day: string | null;
  startMin: number | null;
  endMin: number | null;
  remindMin: number | null;
  repeat: Repeat;
}

export const noTime: TimeValue = {
  day: null,
  startMin: null,
  endMin: null,
  remindMin: null,
  repeat: "none",
};

/** The reminder a new time gets: the person's default in Settings ("none" or minutes). */
export function defaultRemind(setting: string | null): number | null {
  if (setting === "none") return null;
  const n = setting === null ? DEFAULT_REMIND : Number(setting);
  return Number.isInteger(n) && n >= 0 && n <= 10080 ? n : DEFAULT_REMIND;
}

export function setDay(v: TimeValue, day: string | null): TimeValue {
  return day === null ? noTime : { ...v, day };
}

export function setStart(
  v: TimeValue,
  min: number | null,
  today: string,
  remind: number | null,
): TimeValue {
  if (min === null) return { ...v, startMin: null, endMin: null, remindMin: null };
  let end = v.endMin;
  if (end !== null && v.startMin !== null) end = Math.min(1439, min + (end - v.startMin));
  if (end !== null && end <= min) end = null;
  return {
    ...v,
    day: v.day ?? today,
    startMin: min,
    endMin: end,
    remindMin: v.remindMin ?? remind,
  };
}

export function setEnd(v: TimeValue, min: number | null): TimeValue {
  if (v.startMin === null) return v;
  if (min === null) return { ...v, endMin: null };
  const end = min <= v.startMin ? Math.min(v.startMin + 60, 1439) : min;
  return { ...v, endMin: end > v.startMin ? end : null };
}

export function setRemind(v: TimeValue, min: number | null): TimeValue {
  return v.startMin === null ? v : { ...v, remindMin: min };
}

export function setRepeat(v: TimeValue, repeat: Repeat, today: string): TimeValue {
  return { ...v, repeat, day: v.day ?? (repeat === "none" ? null : today) };
}
