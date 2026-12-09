/**
 * Asking your notes in plain words. The server finds the passages of the notes you can read that
 * best answer the question, by meaning and by words (its own embedding service; nothing goes to a
 * third party). The app shows them as they are, with the note they came from.
 */
import type { components } from "@note/shared";
import type { ApiClient } from "./api";

export type RecallResult = components["schemas"]["RecallResult"];
export type RecallHit = components["schemas"]["RecallHit"];

/** The shortest question worth sending. */
export const MIN_QUESTION_CHARS = 3;
/** How long to wait after the last keystroke before asking. */
export const ASK_DELAY_MS = 500;

export class RecallClient {
  constructor(private readonly api: ApiClient) {}

  ask(question: string, timezone = deviceTimezone()): Promise<RecallResult> {
    const { text, tag } = splitTagFilter(question);
    return this.api.request<RecallResult>("POST", "/v1/recall", {
      body: tag ? { question: text, timezone, tag } : { question: text, timezone },
    });
  }
}

/**
 * A "#tag" in the question narrows the search to the notes with that tag ("#nhà tiền thuê tháng
 * trước"). The first one counts; it is taken out of the words searched for (and is the words when
 * nothing else was typed). Tags are stored lower-case.
 */
export function splitTagFilter(question: string): { text: string; tag?: string } {
  const q = question.trim();
  const m = /(^|\s)#([\p{L}\p{N}_-]{1,50})(?=\s|$)/u.exec(q);
  if (!m || m[2] === undefined) return { text: q };
  const tag = m[2].normalize("NFC").toLowerCase();
  const rest = (q.slice(0, m.index) + " " + q.slice(m.index + m[0].length))
    .replace(/\s+/g, " ")
    .trim();
  return { text: rest === "" ? tag : rest, tag };
}

/** The words to look for notes like this one: its title and the start of its text. */
export function relatedQuestion(title: string, text: string): string {
  const flat = `${title.trim()}. ${text}`.replace(/\s+/g, " ").trim();
  return [...flat].slice(0, 400).join("");
}

/** The hits of a search for related notes, without the note itself, at most `max`. */
export function relatedHits(result: RecallResult | null, selfId: string, max = 8): RecallHit[] {
  return (result?.hits ?? []).filter((h) => h.note_id !== selfId).slice(0, max);
}

export function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Whether a question is long enough to ask. */
export function worthAsking(question: string): boolean {
  return [...question.trim()].length >= MIN_QUESTION_CHARS;
}
