/**
 * Comments on notes (P11): a thin client over the server's comment routes, and the mention helpers
 * the comment box uses. Comments live on the server only (they need the network, like sharing).
 */
import type { components } from "@note/shared";
import type { ApiClient } from "./api";

export type NoteComment = components["schemas"]["Comment"];
export type Person = components["schemas"]["Person"];

export class CommentsClient {
  constructor(private readonly api: ApiClient) {}

  async list(noteId: string): Promise<NoteComment[]> {
    const r = await this.api.request<components["schemas"]["CommentList"]>(
      "GET",
      `/v1/notes/${encodeURIComponent(noteId)}/comments`,
    );
    return r.items;
  }

  async people(noteId: string): Promise<Person[]> {
    const r = await this.api.request<components["schemas"]["PersonList"]>(
      "GET",
      `/v1/notes/${encodeURIComponent(noteId)}/people`,
    );
    return r.items;
  }

  add(noteId: string, body: string, mentions: string[]): Promise<NoteComment> {
    return this.api.request<NoteComment>(
      "POST",
      `/v1/notes/${encodeURIComponent(noteId)}/comments`,
      {
        body: { body, mentions },
      },
    );
  }

  async remove(noteId: string, commentId: string): Promise<void> {
    await this.api.request(
      "DELETE",
      `/v1/notes/${encodeURIComponent(noteId)}/comments/${encodeURIComponent(commentId)}`,
    );
  }
}

/** The name shown for a person in a mention: the part of the email before @. */
export const handleOf = (email: string) => email.split("@")[0] ?? email;

/**
 * The word being typed after "@" at the end of the text, or null. "Hẹn @la" → "la".
 */
export function mentionQuery(text: string): string | null {
  const m = /(?:^|\s)@([\p{L}\p{N}._-]*)$/u.exec(text);
  return m ? m[1]! : null;
}

/** People matching a mention query (by email), the author excluded, at most 5. */
export function mentionCandidates(people: Person[], query: string, self: string | null): Person[] {
  const q = query.toLowerCase();
  return people.filter((p) => p.user_id !== self && p.email.toLowerCase().includes(q)).slice(0, 5);
}

/** Replaces the "@query" being typed with "@handle ". */
export function insertMention(text: string, person: Person): string {
  return text.replace(/@([\p{L}\p{N}._-]*)$/u, `@${handleOf(person.email)} `);
}

/** The people still mentioned in the final text (a mention removed while editing is dropped). */
export function mentionsIn(text: string, picked: Person[]): string[] {
  const ids = new Set<string>();
  for (const p of picked) {
    const handle = handleOf(p.email).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|\\s)@${handle}(?![\\p{L}\\p{N}_-])`, "u").test(text)) ids.add(p.user_id);
  }
  return [...ids];
}
