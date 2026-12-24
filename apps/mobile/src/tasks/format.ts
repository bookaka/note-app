/** Day names and labels for tasks, in Vietnamese or English (no dependence on the phone's locale data). */
import { addDays, daysBetween, parseDay } from "./dates";

const WEEKDAYS = {
  vi: ["Chủ Nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"],
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
} as const;
const WEEKDAYS_SHORT = {
  vi: ["CN", "T2", "T3", "T4", "T5", "T6", "T7"],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
} as const;
const MONTHS_EN = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export type Lang = "vi" | "en";

export function weekdayName(lang: Lang, day: string): string {
  return WEEKDAYS[lang][parseDay(day).getDay()]!;
}

export function weekdayShort(lang: Lang, day: string): string {
  return WEEKDAYS_SHORT[lang][parseDay(day).getDay()]!;
}

export function monthName(lang: Lang, day: string): string {
  const d = parseDay(day);
  return lang === "vi" ? `Tháng ${d.getMonth() + 1}` : MONTHS_EN[d.getMonth()]!;
}

/** "Thứ Tư, 25 tháng 11" / "Wednesday, November 25". */
export function longDate(lang: Lang, day: string): string {
  const d = parseDay(day);
  return lang === "vi"
    ? `${weekdayName(lang, day)}, ${d.getDate()} tháng ${d.getMonth() + 1}`
    : `${weekdayName(lang, day)}, ${MONTHS_EN[d.getMonth()]} ${d.getDate()}`;
}

/** "26/11" in Vietnamese, "11/26" in English. */
export function shortDate(lang: Lang, day: string): string {
  const d = parseDay(day);
  return lang === "vi"
    ? `${d.getDate()}/${d.getMonth() + 1}`
    : `${d.getMonth() + 1}/${d.getDate()}`;
}

/** A day as a person says it: today, tomorrow, yesterday, or the weekday and date. */
export function relativeDay(lang: Lang, day: string, today: string): string {
  if (day === today) return lang === "vi" ? "Hôm nay" : "Today";
  if (day === addDays(today, 1)) return lang === "vi" ? "Ngày mai" : "Tomorrow";
  if (day === addDays(today, -1)) return lang === "vi" ? "Hôm qua" : "Yesterday";
  // a day far from now says its year, so next March is not read as the last one
  const year = Math.abs(daysBetween(today, day)) > 180 ? `/${day.slice(0, 4)}` : "";
  return `${weekdayName(lang, day)}, ${shortDate(lang, day)}${year}`;
}

/** Which "starts in" message fits the wait, and its numbers: minutes, or hours and minutes. */
export function startsIn(
  min: number,
):
  | { key: "startsIn"; vars: { n: number } }
  | { key: "startsInHours"; vars: { h: number } }
  | { key: "startsInHoursMin"; vars: { h: number; n: number } } {
  const wait = Math.max(0, min);
  const h = Math.floor(wait / 60);
  const n = wait % 60;
  if (h === 0) return { key: "startsIn", vars: { n } };
  return n === 0
    ? { key: "startsInHours", vars: { h } }
    : { key: "startsInHoursMin", vars: { h, n } };
}
