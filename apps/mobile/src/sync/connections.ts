/**
 * Connected apps: the AI agents (Claude, Cursor, …) the person has allowed to use their notes.
 * Online only; the server ends a connection's access at once when it is removed.
 */
import type { components } from "@note/shared";
import type { ApiClient } from "./api";

export type Connection = components["schemas"]["Connection"];

export class ConnectionsClient {
  constructor(private readonly api: ApiClient) {}

  async list(): Promise<Connection[]> {
    const res = await this.api.request<components["schemas"]["ConnectionList"]>(
      "GET",
      "/v1/me/connections",
    );
    return res.items;
  }

  /** Ends an agent's access. */
  async revoke(id: string): Promise<void> {
    await this.api.request("DELETE", `/v1/me/connections/${encodeURIComponent(id)}`);
  }
}

/** The scopes of a connection as words the person understands (keys of the message catalog). */
export const SCOPE_KEYS = {
  "notes:read": "scopeNotesRead",
  "notes:write": "scopeNotesWrite",
  "tasks:read": "scopeTasksRead",
  "tasks:write": "scopeTasksWrite",
} as const;
