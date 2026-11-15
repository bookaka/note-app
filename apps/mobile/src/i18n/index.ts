/**
 * Languages: Vietnamese and English. Every text a screen shows comes from these catalogs. The
 * phone's language is the default; Settings can choose one.
 */
import { en } from "./en";
import { vi } from "./vi";

export type MessageKey = keyof typeof vi;
export type Language = "vi" | "en";

const catalogs: Record<Language, Record<MessageKey, string>> = { vi, en };

/** The language to show: the chosen one, or the phone's first language when it is Vietnamese. */
export function resolveLanguage(setting: string | null, deviceTags: string[]): Language {
  if (setting === "vi" || setting === "en") return setting;
  return deviceTags[0]?.toLowerCase().startsWith("vi") ? "vi" : "en";
}

export function translate(
  lang: Language,
  key: MessageKey,
  params: Record<string, string | number> = {},
): string {
  return catalogs[lang][key].replace(/\{(\w+)\}/g, (m, name: string) =>
    name in params ? String(params[name]) : m,
  );
}

/** The device's time zone (times are stored in UTC and only shown in this zone). */
export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The calendar day of a UTC instant in a time zone, as a day number. */
function dayIn(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day")) / 86_400_000;
}

/**
 * "Today", "Yesterday", or a short date in the language. ms and now are UTC instants; the calendar
 * day is the one in timeZone (default: the device's zone).
 */
export function formatRelativeDate(
  lang: Language,
  ms: number,
  now: number,
  timeZone: string = deviceTimeZone(),
): string {
  const days = dayIn(now, timeZone) - dayIn(ms, timeZone);
  if (days === 0) return translate(lang, "today");
  if (days === 1) return translate(lang, "yesterday");
  const year = (t: number) =>
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric" }).format(new Date(t));
  const sameYear = year(ms) === year(now);
  return new Intl.DateTimeFormat(lang === "vi" ? "vi-VN" : "en-GB", {
    timeZone,
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(new Date(ms));
}
