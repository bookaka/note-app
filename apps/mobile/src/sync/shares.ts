/**
 * Note shares (P4): the calls behind the share screen and "Leave this note". Online only. The
 * server decides who may do what (only the owner shares and revokes; a recipient may leave).
 */
import type { components } from "@note/shared";
import type { ApiClient } from "./api";

export type Share = components["schemas"]["Share"];
export type AffectedShare = components["schemas"]["AffectedShare"];

const notePath = (note: string) => `/v1/notes/${encodeURIComponent(note)}/shares`;

export class SharesClient {
  constructor(private readonly api: ApiClient) {}

  async list(note: string): Promise<Share[]> {
    const res = await this.api.request<components["schemas"]["ShareList"]>("GET", notePath(note));
    return res.items;
  }

  /** Shares the note with a member of a team both belong to (owner). */
  add(note: string, userId: string, teamId: string): Promise<Share> {
    return this.api.request<Share>("POST", notePath(note), {
      body: { user_id: userId, team_id: teamId },
    });
  }

  /** The owner revokes a share, or (userId = the caller) a recipient leaves the note. */
  async remove(note: string, userId: string): Promise<void> {
    await this.api.request("DELETE", `${notePath(note)}/${encodeURIComponent(userId)}`);
  }

  /** The shares that end if this member leaves or is removed from the team. */
  async preview(team: string, userId: string): Promise<AffectedShare[]> {
    const res = await this.api.request<components["schemas"]["AffectedShareList"]>(
      "GET",
      `/v1/teams/${encodeURIComponent(team)}/members/${encodeURIComponent(userId)}/shares`,
    );
    return res.items;
  }
}
