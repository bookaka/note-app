/**
 * Maps an outbox row to the API request that tells the server about it. Patches carry the
 * entity's local version as base_version (advisory: the server applies the write anyway and says
 * "superseded"); deletes carry deleted_with, the top folder of a trashed branch, so other devices
 * show the branch as one trash item. A branch is still one request per folder and per note.
 */
import type { OutboxRow } from "../store/outbox";

export interface ApiRequest {
  method: string;
  path: string;
  body?: unknown;
  idempotencyKey: string;
}

/** The fields a patch may carry: outbox payload key → API field. */
const NOTE_FIELDS = { title: "title", tags: "tags", folderId: "folder_id" } as const;
const FOLDER_FIELDS = { name: "name", parentId: "parent_id" } as const;

function pick(
  payload: Record<string, unknown>,
  fields: Record<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [from, to] of Object.entries(fields)) if (from in payload) out[to] = payload[from];
  return out;
}

/** The request for a row, or null when there is nothing to send (an empty patch, a broken row). */
export function toRequest(row: OutboxRow, local: { version: number }): ApiRequest | null {
  const base = row.entity === "note" ? "/v1/notes" : "/v1/folders";
  const fields = row.entity === "note" ? NOTE_FIELDS : FOLDER_FIELDS;
  const path = `${base}/${encodeURIComponent(row.entityId)}`;
  const idempotencyKey = apiKey(row);
  switch (row.op) {
    case "create": {
      if (row.payload.id !== row.entityId) return null;
      return {
        method: "POST",
        path: base,
        body: { id: row.entityId, ...pick(row.payload, fields) },
        idempotencyKey,
      };
    }
    case "update":
    case "move": {
      const body = pick(row.payload, fields);
      if (Object.keys(body).length === 0) return null;
      return {
        method: "PATCH",
        path,
        body: { base_version: local.version, ...body },
        idempotencyKey,
      };
    }
    case "delete": {
      const top = row.payload.deletedWith;
      const query = typeof top === "string" ? `?deleted_with=${encodeURIComponent(top)}` : "";
      return { method: "DELETE", path: path + query, idempotencyKey };
    }
    case "restore":
      return { method: "POST", path: `${path}/restore`, idempotencyKey };
    case "purge":
      return { method: "DELETE", path: `${path}/permanent`, idempotencyKey };
    default:
      return null;
  }
}

const KEY_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The row's key as the API takes it (1 to 64 URL-safe characters). Rows queued before the key
 * format was fixed carry "<op>-<entity id>-<random uuid>" (80 characters): they are sent as
 * "<op>-<random uuid>", the same on every retry.
 */
function apiKey(row: OutboxRow): string {
  const key = row.idempotencyKey;
  if (KEY_SHAPE.test(key)) return key;
  return `${row.op}-${key.replace(/[^A-Za-z0-9_-]/g, "").slice(-36)}`;
}
