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
    return this.api.request<RecallResult>("POST", "/v1/recall", {
      body: { question: question.trim(), timezone },
    });
  }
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
