/**
 * Which layout the Today widget draws for the size the launcher gave it, and the small texts it
 * needs. Pure functions, so they are tested without a phone.
 *
 * The launcher reports the size in dp. A 2x2 widget is about 110-180 dp on each side, 4 cells wide
 * is about 250-360 dp, and 4 cells high about 250-400 dp.
 */

export type RingLayout = "compact" | "wide" | "list";

/** Smallest height (dp) that shows a list of tasks under the ring. */
export const LIST_MIN_HEIGHT = 240;
/** Smallest width (dp) that puts the ring and the next task side by side. */
export const WIDE_MIN_WIDTH = 240;

/**
 * compact: the 2x2 card (ring and count, then the next task); wide: ring on the left, texts on the
 * right; list: tall enough for several tasks. An unknown size (a preview) is drawn compact.
 */
export function ringLayout(width?: number, height?: number): RingLayout {
  if (height !== undefined && height >= LIST_MIN_HEIGHT) return "list";
  if (width !== undefined && width >= WIDE_MIN_WIDTH) return "wide";
  return "compact";
}

/** Height (dp) taken by the header and the ring before the list starts, and by each task row. */
const LIST_HEAD = 150;
const LIST_ROW = 46;

/** How many task rows fit in a list-layout widget of this height (at least 1, at most `have`). */
export function listRows(height: number | undefined, have: number): number {
  if (height === undefined) return Math.min(have, 2);
  return Math.max(1, Math.min(have, Math.floor((height - LIST_HEAD) / LIST_ROW)));
}

const VI_DAYS = ["Chủ nhật", "Thứ hai", "Thứ ba", "Thứ tư", "Thứ năm", "Thứ sáu", "Thứ bảy"];
const EN_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const EN_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "Thứ ba · 8/12" or "Tue · Dec 8", for the local day of `now`. */
export function dayLine(now: number, lang: "vi" | "en"): string {
  const d = new Date(now);
  if (lang === "vi") return `${VI_DAYS[d.getDay()]} · ${d.getDate()}/${d.getMonth() + 1}`;
  return `${EN_DAYS[d.getDay()]} · ${EN_MONTHS[d.getMonth()]} ${d.getDate()}`;
}
