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

let zone: { offset: number; name: string } | undefined;

/**
 * The device's time zone (times are stored in UTC and only shown in this zone). Asking for it is slow
 * and every row with a date needs it, so it is asked again only when the clock's offset changed.
 */
export function deviceTimeZone(): string {
  const offset = new Date().getTimezoneOffset();
  if (zone?.offset !== offset) {
    zone = { offset, name: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }
  return zone.name;
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** A date format, made once: making one costs far more than using it. */
function dateFormat(
  locale: string,
  timeZone: string,
  parts: "numbers" | "day" | "dayYear",
): Intl.DateTimeFormat {
  const key = `${locale} ${timeZone} ${parts}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(
      locale,
      parts === "numbers"
        ? { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }
        : {
            timeZone,
            day: "numeric",
            month: "short",
            ...(parts === "dayYear" ? { year: "numeric" } : {}),
          },
    );
    formats.set(key, format);
  }
  return format;
}

/** The calendar day of a UTC instant in a time zone, as a day number, and its year. */
function dayIn(ms: number, timeZone: string): { day: number; year: number } {
  const parts = dateFormat("en-CA", timeZone, "numbers").formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const year = get("year");
  return { day: Date.UTC(year, get("month") - 1, get("day")) / 86_400_000, year };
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
  const then = dayIn(ms, timeZone);
  const today = dayIn(now, timeZone);
  if (then.day === today.day) return translate(lang, "today");
  if (then.day === today.day - 1) return translate(lang, "yesterday");
  return dateFormat(
    lang === "vi" ? "vi-VN" : "en-GB",
    timeZone,
    then.year === today.year ? "day" : "dayYear",
  ).format(new Date(ms));
}
