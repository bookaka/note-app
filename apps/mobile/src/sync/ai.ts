/**
 * AI answers (P8): summaries of a note and questions about notes. The server decides everything
 * that matters (consent, caps, which notes may be read); the app chooses the notes to send - the
 * open note, or its own search results for the question - and shows the answer as plain text.
 */
import type { components } from "@note/shared";
import type { ApiClient } from "./api";
import { deviceTimezone } from "./recall";
import type { ChatReply, WireMessage } from "./chat";

export type AiStatus = components["schemas"]["AIStatus"];
export type AiAnswer = components["schemas"]["AIAnswer"];

/** The most notes one question may use (the server's limit). */
export const MAX_CONTEXT_NOTES = 8;

export class AiClient {
  constructor(private readonly api: ApiClient) {}

  status(): Promise<AiStatus> {
    return this.api.request<AiStatus>("GET", "/v1/ai");
  }

  async consent(version: number): Promise<void> {
    await this.api.request("POST", "/v1/ai/consent", { body: { version } });
  }

  summary(noteId: string): Promise<AiAnswer> {
    return this.api.request<AiAnswer>("POST", "/v1/ai/summary", { body: { note_id: noteId } });
  }

  /**
   * A question about the notes, answered by the server from passages of them (or from one note, when
   * `noteId` is given). The reply is already checked: see chat.ts.
   */
  chat(
    messages: WireMessage[],
    opts: { noteId?: string; allowExtra?: boolean } = {},
  ): Promise<ChatReply> {
    return this.api.request<ChatReply>("POST", "/v1/ai/chat", {
      body: {
        messages,
        timezone: deviceTimezone(),
        ...(opts.noteId ? { note_id: opts.noteId } : {}),
        ...(opts.allowExtra ? { allow_extra: true } : {}),
      },
    });
  }

  ask(question: string, noteIds: string[]): Promise<AiAnswer> {
    return this.api.request<AiAnswer>("POST", "/v1/ai/ask", {
      body: { question: question.trim(), note_ids: noteIds.slice(0, MAX_CONTEXT_NOTES) },
    });
  }
}

/**
 * The notes to answer a question from: the local search hits that the server already has
 * (version > 0), in search order, at most 8, without duplicates.
 */
export function contextNotes(hits: { id: string; version: number }[]): string[] {
  const out: string[] = [];
  for (const h of hits) {
    if (h.version > 0 && !out.includes(h.id)) out.push(h.id);
    if (out.length === MAX_CONTEXT_NOTES) break;
  }
  return out;
}
