/**
 * Questions about tasks ("hôm nay tôi cần làm gì", "what is due this week") are answered from the
 * task list on this device, not from the notes: the list is exact, works offline, and needs no
 * server. A question that names no task word and no time is a question about notes.
 */
import { addDays, isDoneOn, isOnDay, weekStart } from "./dates";
import type { Task } from "./model";

export type TaskIntent =
  | { kind: "today" } // today's tasks and what is overdue: "what do I need to do"
  | { kind: "day"; day: string; word: "tomorrow" | "yesterday" }
  | { kind: "week"; from: string; to: string; word: "this" | "next" }
  | { kind: "overdue" };

/** Lowercase without accents, so "Hôm nay" and "hom nay" read the same. */
function plain(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d");
}

// words that say the person is asking about things to do
const TASKY = [
  /\blam gi\b/,
  /\bcan lam\b/,
  /\bphai lam\b/,
  /\bviec\b/,
  /\bcong viec\b/,
  /\btasks?\b/,
  /\bto-?dos?\b/,
  /\bto do\b/,
  /\bdeadlines?\b/,
  /\bhan chot\b/,
  /\bdue\b/,
  /\bplan\b/,
  /\bkeo hoan\b/,
  /\boverdue\b/,
  /\bqua han\b/,
  /\btre han\b/,
  /\bwhat should i do\b/,
  /\bwhat do i have\b/,
];

/**
 * What a question asks of the task list, or null when it is about notes. `today` is the person's
 * today ("YYYY-MM-DD"). A search that uses filters (is:task, #list) is not a question: callers skip it.
 */
export function taskIntent(question: string, today: string): TaskIntent | null {
  const q = plain(question);
  // one word ("task", "việc") is a search for that word; a question has at least two
  if (q.split(/\s+/).filter(Boolean).length < 2) return null;
  if (!TASKY.some((re) => re.test(q))) return null;
  if (/\bqua han\b|\btre han\b|\boverdue\b/.test(q)) return { kind: "overdue" };
  if (/\btuan (sau|toi)\b|\bnext week\b/.test(q)) {
    const from = addDays(weekStart(today), 7);
    return { kind: "week", from, to: addDays(from, 6), word: "next" };
  }
  if (/\btuan nay\b|\bthis week\b/.test(q)) {
    const from = weekStart(today);
    return { kind: "week", from, to: addDays(from, 6), word: "this" };
  }
  if (/\bngay mai\b|\bmai\b|\btomorrow\b/.test(q))
    return { kind: "day", day: addDays(today, 1), word: "tomorrow" };
  if (/\bhom qua\b|\byesterday\b/.test(q))
    return { kind: "day", day: addDays(today, -1), word: "yesterday" };
  return { kind: "today" };
}

export interface TaskHit {
  task: Task;
  day: string;
}

/** The tasks a question asks for, in the order to show them: by day, then by start time. */
export function tasksFor(intent: TaskIntent, tasks: Task[], today: string): TaskHit[] {
  const top = tasks.filter((t) => t.parentId === null);
  const out: TaskHit[] = [];
  const addDay = (day: string, openOnly: boolean) => {
    for (const task of top) {
      if (task.day === null || !isOnDay(task, day)) continue;
      if (openOnly && isDoneOn(task, day)) continue;
      out.push({ task, day });
    }
  };
  const overdue = () => {
    for (const task of top) {
      if (task.day !== null && task.repeat === "none" && task.doneDay === null && task.day < today)
        out.push({ task, day: task.day });
    }
  };
  switch (intent.kind) {
    case "overdue":
      overdue();
      break;
    case "today":
      overdue();
      addDay(today, true);
      break;
    case "day":
      addDay(intent.day, intent.word === "tomorrow");
      break;
    case "week":
      for (let d = intent.from; d <= intent.to; d = addDays(d, 1)) addDay(d, true);
      break;
  }
  return out.sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      (a.task.startMin ?? 24 * 60) - (b.task.startMin ?? 24 * 60) ||
      a.task.createdAt - b.task.createdAt,
  );
}
