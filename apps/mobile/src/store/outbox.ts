/**
 * The outbox: every change to a note or a folder records what the server must be told, in the same
 * transaction as the change. Nothing sends in P2; P3a-app drains it, using each row's idempotency
 * key so a retry never applies a change twice.
 */
import type { StoreContext } from "./context";

export type OutboxEntity = "note" | "folder";
export type OutboxOp = "create" | "update" | "move" | "delete" | "restore" | "purge";

export interface OutboxRow {
  id: number;
  entity: OutboxEntity;
  entityId: string;
  op: OutboxOp;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  createdAt: number;
  /** When the row was last sent to the server (null: never). */
  attemptedAt: number | null;
}

export function recordOutbox(
  ctx: StoreContext,
  entity: OutboxEntity,
  entityId: string,
  op: OutboxOp,
  payload: object,
): void {
  ctx.db.run(
    `INSERT INTO outbox (space, entity, entity_id, op, payload, idempotency_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ctx.space,
    entity,
    entityId,
    op,
    JSON.stringify(payload),
    `${op}-${ctx.newId()}`, // at most 64 URL-safe characters (the API's Idempotency-Key rule)
    ctx.now(),
  );
}

export function pendingOutbox(ctx: StoreContext): OutboxRow[] {
  return ctx.db
    .all<{
      id: number;
      entity: OutboxEntity;
      entity_id: string;
      op: OutboxOp;
      payload: string;
      idempotency_key: string;
      created_at: number;
      attempted_at: number | null;
    }>("SELECT * FROM outbox WHERE space = ? ORDER BY id", ctx.space)
    .map((r) => ({
      id: r.id,
      entity: r.entity,
      entityId: r.entity_id,
      op: r.op,
      payload: JSON.parse(r.payload) as Record<string, unknown>,
      idempotencyKey: r.idempotency_key,
      createdAt: r.created_at,
      attemptedAt: r.attempted_at,
    }));
}
