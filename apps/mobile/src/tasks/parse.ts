/**
 * The quick-add line (P14): "gọi khách ABC mai 9h-10h #công-việc !" becomes a task. Understands
 * Vietnamese (with or without diacritics) and English in the same line: days (today, tomorrow,
 * weekdays, dd/mm), times and ranges (9h, 9h30, 14:30, 9am, 9-10am, 9h-10h30, "9h tối"),
 * repeats (every day/week/Monday), "#list" and a lone "!" for priority. What it understands is
 * reported as spans, so the input can highlight it; the rest is the title.
 */
import { addDays, parseDay, toDay, weekdayOf } from "./dates";
import { isDay, type Repeat } from "./model";

export type SpanKind = "date" | "time" | "repeat" | "list" | "priority";

export interface Span {
  start: number;
  end: number;
  kind: SpanKind;
}

export interface Parsed {
  /** The text that was read (NFC-normalized); spans index into it. */
  text: string;
  title: string;
  day: string | null;
  startMin: number | null;
  endMin: number | null;
  repeat: Repeat;
  list: string;
  priority: boolean;
  spans: Span[];
}

const L = "(?<![\\p{L}\\p{N}])";
const R = "(?![\\p{L}\\p{N}])";
const PERIOD = "am|pm|s[aá]ng|chi[eề]u|t[oố]i|tr[uư]a";

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase();

/** 0 = Sunday … 6 = Saturday, from a weekday word in either language. */
const WEEKDAYS: Record<string, number> = {
  hai: 1,
  ba: 2,
  tu: 3,
  nam: 4,
  sau: 5,
  bay: 6,
  cn: 0,
  "chu nhat": 0,
  "2": 1,
  "3": 2,
  "4": 3,
  "5": 4,
  "6": 5,
  "7": 6,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
  sun: 0,
  sunday: 0,
};

function nextWeekday(today: string, target: number, strictlyAfter = false): string {
  let diff = (target - weekdayOf(today) + 7) % 7;
  if (strictlyAfter && diff === 0) diff = 7;
  return addDays(today, diff);
}

function to24(h: number, period: string | undefined): number {
  const p = period ? fold(period) : "";
  if (p === "am") return h === 12 ? 0 : h;
  if (p === "pm") return h < 12 ? h + 12 : h;
  if (p === "chieu" || p === "toi") return h < 12 ? h + 12 : h;
  if (p === "trua") return h < 10 ? h + 12 : h;
  return h;
}

export function parseQuickAdd(input: string, today: string): Parsed {
  const text = input.normalize("NFC");
  let work = text;
  const spans: Span[] = [];
  const out: Parsed = {
    text,
    title: "",
    day: null,
    startMin: null,
    endMin: null,
    repeat: "none",
    list: "",
    priority: false,
    spans,
  };

  /** Finds the first match the reader accepts, blanks it out and records its span. */
  const take = (re: RegExp, kind: SpanKind, read: (m: RegExpExecArray) => boolean): boolean => {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (let m = g.exec(work); m !== null; m = g.exec(work)) {
      if (!read(m)) continue;
      spans.push({ start: m.index, end: m.index + m[0].length, kind });
      work = work.slice(0, m.index) + " ".repeat(m[0].length) + work.slice(m.index + m[0].length);
      return true;
    }
    return false;
  };

  // 1. Repeats ("every Monday" also sets the day).
  const weekdayWord =
    "th[uứ]\\s*[\\p{L}\\d]+|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thur?s?|fri|sat|sun";
  take(new RegExp(`${L}(?:m[oỗ]i|every)\\s+(${weekdayWord})${R}`, "iu"), "repeat", (m) => {
    const word = fold(m[1]!).replace(/^thu\s*/, "");
    const wd = WEEKDAYS[word] ?? WEEKDAYS[fold(m[1]!)];
    if (wd === undefined) return false;
    out.repeat = "weekly";
    out.day = nextWeekday(today, wd);
    return true;
  });
  if (out.repeat === "none") {
    take(
      new RegExp(`${L}(?:m[oỗ]i\\s+tu[aầ]n|h[aằà]ng\\s+tu[aầ]n|every\\s+week|weekly)${R}`, "iu"),
      "repeat",
      () => {
        out.repeat = "weekly";
        return true;
      },
    );
  }
  if (out.repeat === "none") {
    take(
      new RegExp(
        `${L}(?:m[oỗ]i\\s+ng[aà]y|h[aằà]ng\\s+ng[aà]y|m[oỗ]i\\s+(?:s[aá]ng|chi[eề]u|t[oố]i)|every\\s*day|daily|every\\s+(?:morning|afternoon|evening|night))${R}`,
        "iu",
      ),
      "repeat",
      () => {
        out.repeat = "daily";
        return true;
      },
    );
  }

  if (out.repeat === "none") {
    take(
      new RegExp(
        `${L}(?:c[aá]c\\s+ng[aà]y\\s+trong\\s+tu[aầ]n|ng[aà]y\\s+th[uư][oờ]ng|m[oỗ]i\\s+ng[aà]y\\s+l[aà]m\\s+vi[eệ]c|every\\s+weekday|weekdays)${R}`,
        "iu",
      ),
      "repeat",
      () => {
        out.repeat = "weekdays";
        return true;
      },
    );
  }
  if (out.repeat === "none") {
    take(
      new RegExp(
        `${L}(?:m[oỗ]i\\s+th[aá]ng|h[aằà]ng\\s+th[aá]ng|every\\s+month|monthly)${R}`,
        "iu",
      ),
      "repeat",
      () => {
        out.repeat = "monthly";
        return true;
      },
    );
  }

  // 2. The day.
  const setDay = (d: string) => {
    if (out.day === null) out.day = d;
    return true;
  };
  take(new RegExp(`${L}(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}|\\d{2}))?${R}`, "u"), "date", (m) => {
    const dd = Number(m[1]);
    const mm = Number(m[2]);
    const t = parseDay(today);
    let year = m[3] ? Number(m[3]) : t.getFullYear();
    if (year < 100) year += 2000;
    const fmt = (y: number) => `${y}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
    let day = fmt(year);
    if (!isDay(day)) return false;
    if (!m[3] && day < today) day = fmt(year + 1);
    return isDay(day) && setDay(day);
  });
  if (!spans.some((s) => s.kind === "date")) {
    const relative: [RegExp, number][] = [
      [new RegExp(`${L}(?:h[oô]m\\s+nay|today|tonight)${R}`, "iu"), 0],
      [new RegExp(`${L}(?:ng[aà]y\\s+kia|ng[aà]y\\s+m[oố]t|m[oố]t)${R}`, "iu"), 2],
      [new RegExp(`${L}(?:ng[aà]y\\s+mai|tomorrow|tmr)${R}`, "iu"), 1],
    ];
    for (const [re, plus] of relative) {
      if (spans.some((s) => s.kind === "date")) break;
      take(re, "date", () => setDay(addDays(today, plus)));
    }
  }
  if (!spans.some((s) => s.kind === "date")) {
    // "mai" alone is also a name: only lowercase, or a capital followed by a time ("Mai 9h").
    take(new RegExp(`${L}mai${R}`, "iu"), "date", (m) => {
      const lower = m[0] === "mai";
      const followedByTime = /^\s*\d/.test(work.slice(m.index + m[0].length));
      return (lower || (m.index === 0 && followedByTime)) && setDay(addDays(today, 1));
    });
  }
  if (!spans.some((s) => s.kind === "date")) {
    take(
      new RegExp(
        `${L}(?:(next|tu[aầ]n\\s+sau)\\s+)?(?:th[uứ]\\s*([\\p{L}\\d]+)|(ch[uủ]\\s*nh[aậ]t|cn)|(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thur?s?|fri|sat|sun))${R}`,
        "iu",
      ),
      "date",
      (m) => {
        const word = m[2] ? fold(m[2]) : m[3] ? fold(m[3]) : fold(m[4]!);
        const wd = WEEKDAYS[word];
        if (wd === undefined) return false;
        return setDay(nextWeekday(today, wd, !!m[1]));
      },
    );
  }

  // 3. The time: a range first, then a single time.
  const part = "(?:(?::|h)(\\d{2})?|\\s?gi[oờ]\\s?(\\d{2})?)";
  const marker = /[:h]|gi[oờ]|am|pm|s[aá]ng|chi[eề]u|t[oố]i|tr[uư]a/iu;
  const hm = (h: string, a: string | undefined, b: string | undefined) => {
    const hour = Number(h);
    const minute = Number(a ?? b ?? 0);
    return hour <= 23 && minute <= 59 ? { hour, minute } : null;
  };
  const rangeRe = new RegExp(
    `${L}(\\d{1,2})${part}?(?:\\s?(${PERIOD}))?(?:\\s*[-–—]\\s*|\\s+(?:to|đ[eế]n|t[oớ]i)\\s+)(\\d{1,2})${part}?(?:\\s?(${PERIOD}))?${R}`,
    "iu",
  );
  take(rangeRe, "time", (m) => {
    if (!marker.test(m[0].replace(/\d+/g, ""))) return false;
    const a = hm(m[1]!, m[2], m[3]);
    const b = hm(m[5]!, m[6], m[7]);
    if (!a || !b) return false;
    // "3pm-4pm" says both halves; "9-10am" and "3pm-4" say one, which then goes for both
    const own = m[4];
    const last = m[8];
    let end = to24(b.hour, last ?? own) * 60 + b.minute;
    let start = to24(a.hour, own ?? last) * 60 + a.minute;
    if (!own && start >= end && start >= 12 * 60) start -= 12 * 60;
    if (!last && own && end <= start) end += 12 * 60; // "11am-1"
    if (start >= end || end > 1439) return false;
    out.startMin = start;
    out.endMin = end;
    return true;
  });
  if (out.startMin === null) {
    take(
      new RegExp(
        `${L}(\\d{1,2})(?:${part}(?:\\s?(${PERIOD}))?|(?::(\\d{2}))?\\s?(am|pm))${R}`,
        "iu",
      ),
      "time",
      (m) => {
        const t = hm(m[1]!, m[2] ?? m[5], m[3]);
        if (!t) return false;
        const period = m[4] ?? m[6];
        const min = to24(t.hour, period) * 60 + t.minute;
        if (min > 1439) return false;
        out.startMin = min;
        return true;
      },
    );
  }

  // 4. "#list" and "!".
  take(new RegExp(`${L}#([\\p{L}\\p{N}_-]+)`, "u"), "list", (m) => {
    const name = m[1]!.replace(/[-_]+/g, " ").trim();
    out.list = name.charAt(0).toLocaleUpperCase() + name.slice(1);
    return name !== "";
  });
  take(/(?<=^|\s)!{1,3}(?=\s|$)/, "priority", () => {
    out.priority = true;
    return true;
  });

  // The title is what is left.
  spans.sort((a, b) => a.start - b.start);
  let title = "";
  let at = 0;
  for (const s of spans) {
    title += text.slice(at, s.start) + " ";
    at = s.end;
  }
  title += text.slice(at);
  title = title.replace(/\s+/g, " ").trim();
  title = title
    .replace(/(?:\s+(?:l[uú]c|v[aà]o|at|on|from|t[uừ]|ng[aà]y|v[aà]o l[uú]c))+$/iu, "")
    .trim();
  out.title = title;

  if (out.day === null && out.startMin !== null) out.day = today;
  if (out.day === null && out.repeat !== "none") out.day = today;
  return out;
}

/** The day label of a parsed day relative to today, for the chips ("today", "tomorrow"…). */
export function dayKind(
  day: string | null,
  today: string,
): "none" | "today" | "tomorrow" | "other" {
  if (day === null) return "none";
  if (day === today) return "today";
  if (day === addDays(today, 1)) return "tomorrow";
  return "other";
}

export { toDay };

/** The text with what was read as the given kinds taken out (for a chip's "x"), spaces tidied. */
export function stripSpans(parsed: Pick<Parsed, "text" | "spans">, kinds: SpanKind[]): string {
  let out = "";
  let at = 0;
  for (const s of parsed.spans) {
    if (!kinds.includes(s.kind)) continue;
    out += parsed.text.slice(at, s.start);
    at = s.end;
  }
  out += parsed.text.slice(at);
  return out.replace(/\s{2,}/g, " ").trim();
}
