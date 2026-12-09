/**
 * Teams (P3b): the calls behind the team screens. Teams are online-only: nothing here is stored on
 * the device, every call goes to the server, and an offline call fails with NetworkError (the
 * screens say a network is needed). Who may do what is decided by the server; the app only hides
 * the owner actions from members.
 */
import type { components } from "@note/shared";
import type { ApiClient } from "./api";

export type Team = components["schemas"]["Team"];
export type TeamDetail = components["schemas"]["TeamDetail"];
export type Member = components["schemas"]["Member"];
export type Invitation = components["schemas"]["Invitation"];
export type NewInvitation = components["schemas"]["NewInvitation"];
export type InvitationPreview = components["schemas"]["InvitationPreview"];
export type TeamRole = components["schemas"]["TeamRole"];

/** A user can have created this many teams that still exist (server rule). */
export const MAX_TEAMS_CREATED = 3;
/** The longest team name. */
export const MAX_TEAM_NAME = 100;

/** The shape of an invitation code: "ni_" and 43 URL-safe characters. */
const CODE_SHAPE = /^ni_[A-Za-z0-9_-]{43}$/;

/**
 * The code in what someone pasted: the bare code, or a message that contains it (the share text
 * the inviter sent). Null when there is no code in it.
 */
export function extractCode(text: string): string | null {
  const trimmed = text.trim();
  if (CODE_SHAPE.test(trimmed)) return trimmed;
  const m = /ni_[A-Za-z0-9_-]{43}/.exec(trimmed);
  return m ? m[0] : null;
}

/** A valid team name after trimming, or null. */
export function cleanTeamName(name: string): string | null {
  const n = name.trim();
  const chars = [...n].length;
  // eslint-disable-next-line no-control-regex
  if (chars < 1 || chars > MAX_TEAM_NAME || /[\u0000-\u001f\u007f]/.test(n)) return null;
  return n;
}

const path = (team: string) => `/v1/teams/${encodeURIComponent(team)}`;

export class TeamsClient {
  constructor(
    private readonly api: ApiClient,
    private readonly newId: () => string = () => globalThis.crypto.randomUUID(),
  ) {}

  async list(): Promise<Team[]> {
    const res = await this.api.request<components["schemas"]["TeamList"]>("GET", "/v1/teams");
    return res.items;
  }

  /**
   * Creates a team (the caller becomes its owner). The id is chosen here and reused on a retry,
   * so a lost answer never uses up a second of the three team slots.
   */
  async create(name: string, id: string = this.newId()): Promise<Team> {
    return this.api.request<Team>("POST", "/v1/teams", { body: { id, name } });
  }

  get(team: string): Promise<TeamDetail> {
    return this.api.request<TeamDetail>("GET", path(team));
  }

  rename(team: string, name: string): Promise<Team> {
    return this.api.request<Team>("PATCH", path(team), { body: { name } });
  }

  async remove(team: string): Promise<void> {
    await this.api.request("DELETE", path(team));
  }

  async invitations(team: string): Promise<Invitation[]> {
    const res = await this.api.request<components["schemas"]["InvitationList"]>(
      "GET",
      `${path(team)}/invitations`,
    );
    return res.items;
  }

  /** A new invitation; its code is shown only in this answer. */
  invite(team: string): Promise<NewInvitation> {
    return this.api.request<NewInvitation>("POST", `${path(team)}/invitations`);
  }

  async revokeInvitation(team: string, invitation: string): Promise<void> {
    await this.api.request("DELETE", `${path(team)}/invitations/${encodeURIComponent(invitation)}`);
  }

  setRole(team: string, user: string, role: TeamRole): Promise<Member> {
    return this.api.request<Member>("PATCH", `${path(team)}/members/${encodeURIComponent(user)}`, {
      body: { role },
    });
  }

  /** Removes a member (owners), or leaves the team when `user` is the caller. */
  async removeMember(team: string, user: string): Promise<void> {
    await this.api.request("DELETE", `${path(team)}/members/${encodeURIComponent(user)}`);
  }

  /** Joins a team with a code, as the signed-in user. */
  join(code: string): Promise<Team> {
    return this.api.request<Team>("POST", "/v1/invitations/join", { body: { code: code.trim() } });
  }

  /** Which team a code is for (works signed out). */
  preview(code: string): Promise<InvitationPreview> {
    return this.api.request<InvitationPreview>("POST", "/v1/invitations/preview", {
      body: { code: code.trim() },
      auth: false,
    });
  }
}
