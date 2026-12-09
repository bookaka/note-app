/**
 * In-app notices from the server (no push). Known kinds get their own text; a kind this app does
 * not know yet gets a generic one, so a newer server never breaks the list.
 *
 * edit_to_deleted_note: an edit (from this or another device) reached a note after it was deleted;
 * the server kept it in a recovered copy (payload.recovered_note_id), which arrives through the feed.
 * mentioned (P11): someone mentioned this account in a comment on the note; it opens the comments.
 */
import type { components } from "@note/shared";
import type { MessageKey } from "../i18n";
import type { ApiClient } from "./api";

export type Notice = components["schemas"]["Notice"];

/** The unread notices, newest first. */
export async function fetchNotices(api: ApiClient): Promise<Notice[]> {
  const list = await api.request<components["schemas"]["NoticeList"]>(
    "GET",
    "/v1/notices?unread=true",
  );
  return list.items;
}

export async function markRead(api: ApiClient, id: string): Promise<void> {
  await api.request("POST", `/v1/notices/${encodeURIComponent(id)}/read`);
}

export interface NoticeMessage {
  key: MessageKey;
  params: Record<string, string>;
  /** The note to open from the notice (the recovered copy when there is one). */
  openNoteId: string | null;
  /** Where to go instead of the note itself (the comments for a mention). */
  openPath?: string;
}

/** What to show for a notice; titleOf gives the local title of a note when this device has it. */
export function noticeMessage(
  n: Notice,
  titleOf: (noteId: string) => string | undefined,
): NoticeMessage {
  const payload = (n.payload ?? {}) as Record<string, unknown>;
  if (n.kind === "edit_to_deleted_note") {
    const copy = typeof payload.recovered_note_id === "string" ? payload.recovered_note_id : null;
    const title =
      (n.note_id ? titleOf(n.note_id) : undefined) ?? (copy ? titleOf(copy) : undefined);
    const openNoteId = copy ?? n.note_id ?? null;
    return title
      ? { key: "noticeEditToDeleted", params: { title }, openNoteId }
      : { key: "noticeEditToDeletedUntitled", params: {}, openNoteId };
  }
  if (n.kind === "mentioned" && n.note_id) {
    const title = titleOf(n.note_id);
    return {
      key: title ? "noticeMentioned" : "noticeMentionedUntitled",
      params: title ? { title } : {},
      openNoteId: n.note_id,
      openPath: `/note/comments/${n.note_id}`,
    };
  }
  return { key: "noticeGeneric", params: {}, openNoteId: n.note_id ?? null };
}
