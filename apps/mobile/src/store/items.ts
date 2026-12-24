/**
 * A person's own items synced between their devices (P12): reminders, pins, templates. A change
 * records the item in item_outbox (rev counts changes); the sync sends the item as it is then
 * (or its removal when it is gone) and acknowledges that rev only, so a change made meanwhile is
 * sent again. Items from the server are applied unless a local change is still waiting (it is
 * newer, and goes to the server next).
 */
import { isStyle } from "./style-rules";
import { base64ToBytes, bytesToBase64 } from "@note/shared";
import { isDay, type Repeat, validTask } from "../tasks/model";
import type { StoreContext } from "./context";
import { deleteDone, doneId, insertDone } from "./task-done";

export type ItemKind = "reminder" | "pin" | "template" | "task" | "page" | "style" | "done";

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
  if (kind === "style") {
    const r = ctx.db.get<{ color: string; icon: string }>(
      "SELECT color, icon FROM item_styles WHERE id = ? AND space = ?",
      id,
      ctx.space,
    );
    return r ? { color: r.color, icon: r.icon } : null;
  }
  if (kind === "page") {
    const r = ctx.db.get<{ parent_id: string }>(
      "SELECT parent_id FROM note_parents WHERE note_id = ? AND space = ?",
      id,
      ctx.space,
    );
    return r ? { parent: r.parent_id } : null;
  }
  if (kind === "done") {
    const r = ctx.db.get<{ task_id: string; day: string }>(
      "SELECT task_id, day FROM task_done WHERE id = ? AND space = ?",
      id,
      ctx.space,
    );
    return r ? { task: r.task_id, day: r.day } : null;
  }
  if (kind === "task") {
    const r = ctx.db.get<{
      title: string;
      day: string | null;
      start_min: number | null;
      end_min: number | null;
      remind_min: number | null;
      repeat: string;
      list: string;
      priority: number;
      done_day: string | null;
      note_id: string | null;
      item_key: string | null;
      parent_id: string | null;
      sort_order: number | null;
      created_at: number;
    }>("SELECT * FROM tasks WHERE id = ? AND space = ?", id, ctx.space);
    return r
      ? {
          title: r.title,
          day: r.day,
          start: r.start_min,
          end: r.end_min,
          remind: r.remind_min,
          repeat: r.repeat,
          list: r.list,
          priority: r.priority === 1,
          done_day: r.done_day,
          note_id: r.note_id,
          item_key: r.item_key,
          parent: r.parent_id,
          order: r.sort_order,
          created_at: r.created_at,
        }
      : null;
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

/** Whether walking up from `start` through the parents reaches `target` (or is `target`). */
export function reaches(ctx: StoreContext, start: string, target: string): boolean {
  let cur: string | undefined = start;
  for (let i = 0; i < 1000 && cur !== undefined; i++) {
    if (cur === target) return true;
    cur = ctx.db.get<{ parent_id: string }>(
      "SELECT parent_id FROM note_parents WHERE note_id = ? AND space = ?",
      cur,
      ctx.space,
    )?.parent_id;
  }
  return false;
}

/** Whether a local change of the item has not reached the server yet. */
function waiting(ctx: StoreContext, kind: string, id: string): boolean {
  const pending = ctx.db.get<{ n: number }>(
    "SELECT count(*) AS n FROM item_outbox WHERE space = ? AND kind = ? AND id = ?",
    ctx.space,
    kind,
    id,
  );
  return (pending?.n ?? 0) > 0;
}

/**
 * An older app or an AI agent ticks a repeating task by its `done_day` alone, without a "done" item:
 * the history follows that day. (Nothing is sent: every device does the same with the same task.)
 */
function followDoneDay(
  ctx: StoreContext,
  taskId: string,
  before: string | null,
  task: RemoteTask,
): void {
  if (task.repeat === "none") return;
  const day = task.done_day;
  if (day !== null) {
    if (isDay(day) && !waiting(ctx, "done", doneId(taskId, day))) insertDone(ctx, taskId, day);
  } else if (before !== null && !waiting(ctx, "done", doneId(taskId, before))) {
    deleteDone(ctx, doneId(taskId, before));
  }
}

/** Applies items from the server; returns how many changed something here. */
export function applyRemoteItems(ctx: StoreContext, items: RemoteItem[]): number {
  let changed = 0;
  ctx.db.tx(() => {
    for (const it of items) {
      if (!UUID.test(it.id)) continue;
      if (waiting(ctx, it.kind, it.id)) continue; // a newer local change goes to the server next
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
      } else if (it.kind === "style") {
        ctx.db.run("DELETE FROM item_styles WHERE id = ? AND space = ?", it.id, ctx.space);
        if (
          d &&
          typeof d.color === "string" &&
          typeof d.icon === "string" &&
          isStyle(d.color, d.icon)
        ) {
          ctx.db.run(
            "INSERT INTO item_styles (space, id, color, icon) VALUES (?, ?, ?, ?)",
            ctx.space,
            it.id,
            d.color,
            d.icon,
          );
        }
      } else if (it.kind === "page") {
        ctx.db.run("DELETE FROM note_parents WHERE note_id = ? AND space = ?", it.id, ctx.space);
        if (d && typeof d.parent === "string" && UUID.test(d.parent) && d.parent !== it.id) {
          // an edit made on another device must not close a loop here
          if (!reaches(ctx, d.parent, it.id)) {
            ctx.db.run(
              "INSERT INTO note_parents (space, note_id, parent_id) VALUES (?, ?, ?)",
              ctx.space,
              it.id,
              d.parent,
            );
          }
        }
      } else if (it.kind === "done") {
        deleteDone(ctx, it.id);
        if (d && typeof d.task === "string" && UUID.test(d.task) && isDay(d.day)) {
          if (doneId(d.task, d.day) === it.id) insertDone(ctx, d.task, d.day);
        }
      } else if (it.kind === "task") {
        const before = ctx.db.get<{ done_day: string | null }>(
          "SELECT done_day FROM tasks WHERE id = ? AND space = ?",
          it.id,
          ctx.space,
        );
        ctx.db.run("DELETE FROM tasks WHERE id = ? AND space = ?", it.id, ctx.space);
        const task = d && readRemoteTask(d);
        if (task) {
          followDoneDay(ctx, it.id, before?.done_day ?? null, task);
          ctx.db.run(
            `INSERT INTO tasks (id, space, title, day, start_min, end_min, remind_min, repeat, list,
                                priority, done_day, note_id, item_key, parent_id, sort_order, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            it.id,
            ctx.space,
            task.title,
            task.day,
            task.start,
            task.end,
            task.remind,
            task.repeat,
            task.list,
            task.priority ? 1 : 0,
            task.done_day,
            task.note_id,
            task.item_key,
            task.parent,
            task.order,
            task.created_at,
            ctx.now(),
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

interface RemoteTask {
  title: string;
  day: string | null;
  start: number | null;
  end: number | null;
  remind: number | null;
  repeat: Repeat;
  list: string;
  priority: boolean;
  done_day: string | null;
  note_id: string | null;
  item_key: string | null;
  parent: string | null;
  order: number | null;
  created_at: number;
}

/** A task from the server, or null when its shape is not one this app understands. */
function readRemoteTask(d: Record<string, unknown>): RemoteTask | null {
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : null);
  const title = str(d.title);
  const repeat = d.repeat;
  const created = int(d.created_at);
  if (title === null || created === null) return null;
  if (
    repeat !== "none" &&
    repeat !== "daily" &&
    repeat !== "weekdays" &&
    repeat !== "weekly" &&
    repeat !== "monthly"
  )
    return null;
  const t: RemoteTask = {
    title,
    day: str(d.day),
    start: int(d.start),
    end: int(d.end),
    remind: int(d.remind),
    repeat,
    list: str(d.list) ?? "",
    priority: d.priority === true,
    done_day: str(d.done_day),
    note_id: str(d.note_id),
    item_key: str(d.item_key),
    parent: str(d.parent),
    order: int(d.order),
    created_at: created,
  };
  const ok = validTask({
    title: t.title,
    day: t.day,
    startMin: t.start,
    endMin: t.end,
    remindMin: t.remind,
    list: t.list,
  });
  return ok ? t : null;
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
