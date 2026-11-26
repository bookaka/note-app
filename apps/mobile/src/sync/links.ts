/**
 * A note's link (read only): the calls behind the "Link" part of the share screen, and the call the
 * page a link opens makes (no sign-in). Online only. Only the owner makes or turns off a link.
 */
import type { components } from "@note/shared";
import { ApiError, type ApiClient } from "./api";

export type NoteLink = components["schemas"]["NoteLink"];
export type PublicNote = components["schemas"]["PublicNote"];

const notePath = (note: string) => `/v1/notes/${encodeURIComponent(note)}/link`;

export class LinksClient {
  constructor(private readonly api: ApiClient) {}

  /** The note's link, or null when it has none. */
  async get(note: string): Promise<NoteLink | null> {
    try {
      return await this.api.request<NoteLink>("GET", notePath(note));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  }

  /** Turns the link on (the same link when it is already on). */
  create(note: string): Promise<NoteLink> {
    return this.api.request<NoteLink>("POST", notePath(note));
  }

  /** Turns the link off: its address stops working. */
  async remove(note: string): Promise<void> {
    await this.api.request("DELETE", notePath(note));
  }

  /** Reads the note a link opens; null when the link does not work (off, or the note is gone). */
  async open(token: string): Promise<PublicNote | null> {
    try {
      return await this.api.request<PublicNote>(
        "GET",
        `/v1/public/notes/${encodeURIComponent(token)}`,
        { auth: false },
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  }
}

/** The address to give out: the server's, or (on the web) this page's own, or null. */
export function linkAddress(link: NoteLink, here?: string): string | null {
  if (link.url) return link.url;
  return here ? `${here.replace(/\/+$/, "")}/#/s/${link.token}` : null;
}
