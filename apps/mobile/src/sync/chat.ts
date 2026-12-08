/**
 * The notes chat: what the screen keeps of a conversation and how it becomes the request. The server
 * answers only from passages of the person's notes and checks every point against them (see
 * apps/api/internal/ai/chat.go); this file never decides what is true, it only shapes the turns.
 */
import type { components } from "@note/shared";

export type ChatReply = components["schemas"]["AIChatReply"];
export type ChatPoint = ChatReply["points"][number];
export type ChatSource = ChatReply["sources"][number];

/** Requests left today of the daily cap; null when the server states no cap. */
export function requestsLeft(usage: { requests: number; request_cap: number }): number | null {
  if (usage.request_cap <= 0) return null;
  return Math.max(0, usage.request_cap - usage.requests);
}

/** The server's limits on a conversation. */
export const MAX_CHAT_MESSAGES = 12;
export const MAX_QUESTION_CHARS = 1000;
export const MAX_HISTORY_CHARS = 2000;

export interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  /** The question, or (for an answer) the plain text standing for it in the history. */
  text: string;
  /** The checked answer behind an assistant turn. */
  reply?: ChatReply;
  /** An answer that could not be fetched (shown as a message, never sent back). */
  failed?: boolean;
}

export interface WireMessage {
  role: "user" | "assistant";
  text: string;
}

/** An answer as the text the server gets back as history: the points only, never the extra. */
export function replyText(reply: ChatReply): string {
  if (!reply.found || reply.points.length === 0) return "(nothing found in the notes)";
  return reply.points.map((p) => `- ${p.text}`).join("\n");
}

function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join("");
}

/**
 * The messages to send for the turns on screen: failed turns and any turn that would break the
 * alternation are left out, text is cut to what the server accepts, and the oldest turns go when
 * there are more than the server takes. The result starts and ends with the person's question.
 */
export function wireMessages(turns: ChatTurn[]): WireMessage[] {
  const out: WireMessage[] = [];
  for (const turn of turns) {
    if (turn.failed) continue;
    const max = turn.role === "user" ? MAX_QUESTION_CHARS : MAX_HISTORY_CHARS;
    const text = clip(turn.text.trim(), max);
    if (text === "") continue;
    const last = out[out.length - 1];
    if (last && last.role === turn.role) {
      // two questions in a row (the answer to the first failed): the later one replaces the earlier
      if (turn.role === "user") out[out.length - 1] = { role: "user", text };
      continue;
    }
    out.push({ role: turn.role, text });
  }
  while (out.length > MAX_CHAT_MESSAGES) out.shift();
  while (out.length > 0 && out[0]?.role !== "user") out.shift();
  return out;
}

/** The numbers of the sources a point cites, as "[1] [2]". */
export function citation(point: ChatPoint): string {
  return point.sources.map((n) => `[${n}]`).join(" ");
}

/** The source with this number, if the answer has it. */
export function sourceOf(reply: ChatReply, n: number): ChatSource | undefined {
  return reply.sources.find((s) => s.n === n);
}
