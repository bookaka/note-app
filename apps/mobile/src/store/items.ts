/**
 * A person's own items synced between their devices (P12): reminders, pins, templates. A change
 * records the item in item_outbox (rev counts changes); the sync sends the item as it is then
 * (or its removal when it is gone) and acknowledges that rev only, so a change made meanwhile is
 * sent again. Items from the server are applied unless a local change is still waiting (it is
 * newer, and goes to the server next).
 */
import { base64ToBytes, bytesToBase64 } from "@note/shared";
import type { StoreContext } from "./context";

export type ItemKind = "reminder" | "pin" | "template";

export interface QueuedItem {
  kind: ItemKind;
  id: string;
  rev: number;
  /** The item's data to send; null: send its removal. */
  data: Record<string, unknown> | null;
}

export interface RemoteItem {
  kind: string;
  id: string;
  data: Record<string, unknown> | null;
  deleted: boolean;
}

export function recordItem(ctx: StoreContext, kind: ItemKind, id: string): void {
  ctx.db.run(
    `INSERT INTO item_outbox (space, kind, id, rev) VALUES (?, ?, ?, 1)
     ON CONFLICT (space, kind, id) DO UPDATE SET rev = rev + 1`,
    ctx.space,
    kind,
    id,
  );
}

function dataOf(ctx: StoreContext, kind: ItemKind, id: string): Record<string, unknown> | null {
  if (kind === "reminder") {
    const r = ctx.db.get<{ note_id: string; at: number; repeat: string }>(
      "SELECT note_id, at, repeat FROM reminders WHERE id = ? AND space = ?",
      id,
      ctx.space,
    );
    return r ? { note_id: r.note_id, at: r.at, repeat: r.repeat } : null;
  }
  if (kind === "pin") {
    const p = ctx.db.get<{ pinned_at: number }>(
      "SELECT pinned_at FROM pins WHERE note_id = ? AND space = ?",
      id,
      ctx.space,
    );
    return p ? { at: p.pinned_at } : null;
  }
  const t = ctx.db.get<{ name: string; body: Uint8Array }>(
    "SELECT name, body FROM templates WHERE id = ? AND space = ?",
    id,
    ctx.space,
  );
  return t ? { name: t.name, body: bytesToBase64(new Uint8Array(t.body)) } : null;
}

/** The items waiting to be sent, with what to send. */
export function queuedItems(ctx: StoreContext, limit: number): QueuedItem[] {
  return ctx.db
    .all<{ kind: ItemKind; id: string; rev: number }>(
      "SELECT kind, id, rev FROM item_outbox WHERE space = ? ORDER BY rowid LIMIT ?",
      ctx.space,
      limit,
    )
    .map((r) => ({ ...r, data: dataOf(ctx, r.kind, r.id) }));
}

/** The server has this rev of the item (or refused it for good): stop sending it. */
export function ackItem(ctx: StoreContext, kind: ItemKind, id: string, rev: number): void {
  ctx.db.run(
    "DELETE FROM item_outbox WHERE space = ? AND kind = ? AND id = ? AND rev = ?",
    ctx.space,
    kind,
    id,
    rev,
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Applies items from the server; returns how many changed something here. */
export function applyRemoteItems(ctx: StoreContext, items: RemoteItem[]): number {
  let changed = 0;
  ctx.db.tx(() => {
    for (const it of items) {
      if (!UUID.test(it.id)) continue;
      const pending = ctx.db.get<{ n: number }>(
        "SELECT count(*) AS n FROM item_outbox WHERE space = ? AND kind = ? AND id = ?",
        ctx.space,
        it.kind,
        it.id,
      );
      if ((pending?.n ?? 0) > 0) continue; // a newer local change goes to the server next
      const d = it.deleted ? null : it.data;
      if (it.kind === "reminder") {
        ctx.db.run("DELETE FROM reminders WHERE id = ? AND space = ?", it.id, ctx.space);
        if (
          d &&
          typeof d.note_id === "string" &&
          typeof d.at === "number" &&
          (d.repeat === "none" || d.repeat === "daily" || d.repeat === "weekly")
        ) {
          ctx.db.run(
            "INSERT INTO reminders (id, note_id, space, at, repeat, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            it.id,
            d.note_id,
            ctx.space,
            d.at,
            d.repeat,
            ctx.now(),
          );
        }
      } else if (it.kind === "pin") {
        ctx.db.run("DELETE FROM pins WHERE note_id = ? AND space = ?", it.id, ctx.space);
        if (d && typeof d.at === "number") {
          ctx.db.run(
            "INSERT INTO pins (space, note_id, pinned_at) VALUES (?, ?, ?)",
            ctx.space,
            it.id,
            d.at,
          );
        }
      } else if (it.kind === "template") {
        ctx.db.run("DELETE FROM templates WHERE id = ? AND space = ?", it.id, ctx.space);
        if (d && typeof d.name === "string" && typeof d.body === "string") {
          let body: Uint8Array;
          try {
            body = base64ToBytes(d.body);
          } catch {
            continue;
          }
          ctx.db.run(
            "INSERT INTO templates (id, space, name, body, created_at) VALUES (?, ?, ?, ?, ?)",
            it.id,
            ctx.space,
            d.name,
            body,
            ctx.now(),
          );
        }
      } else {
        continue; // a kind this app does not know yet
      }
      changed++;
    }
  });
  return changed;
}

export function itemCursor(ctx: StoreContext): number {
  return (
    ctx.db.get<{ cursor: number }>("SELECT cursor FROM item_sync WHERE space = ?", ctx.space)
      ?.cursor ?? 0
  );
}

export function setItemCursor(ctx: StoreContext, cursor: number): void {
  ctx.db.run(
    `INSERT INTO item_sync (space, cursor) VALUES (?, ?)
     ON CONFLICT (space) DO UPDATE SET cursor = excluded.cursor`,
    ctx.space,
    cursor,
  );
}
