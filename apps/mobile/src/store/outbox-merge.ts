/**
 * Before a push, rows the server has never seen are merged so it is told less: several edits of
 * one note become one PATCH, a create and its later edits become one create, and a note made and
 * deleted before it was ever sent is not sent at all. A row that was sent once (attempted_at set)
 * is never touched: a retry must repeat exactly the same request with the same idempotency key.
 *
 * A later row is folded into an earlier row of the same entity, which moves its effect earlier.
 * That is refused when a row in between creates or restores a folder the later row points at
 * (a note moved into a folder made after the note): the later row then stays where it is.
 * The order of everything else is kept.
 */
import type { StoreContext } from "./context";
import type { OutboxEntity, OutboxOp } from "./outbox";

interface Row {
  id: number;
  entity: OutboxEntity;
  entityId: string;
  op: OutboxOp;
  payload: Record<string, unknown>;
  attempted: boolean;
  gone: boolean;
  changed: boolean;
}

const isPatch = (op: OutboxOp) => op === "update" || op === "move";

/** The folders a row needs to exist on the server before it is sent. */
function needs(r: Row): string[] {
  const out: string[] = [];
  for (const k of ["folderId", "parentId"]) {
    const v = r.payload[k];
    if (typeof v === "string") out.push(v);
  }
  return out;
}

/** Merges the unsent rows; true when it changed any. */
export function mergeOutbox(ctx: StoreContext): boolean {
  return ctx.db.tx(() => {
    const rows: Row[] = ctx.db
      .all<{
        id: number;
        entity: OutboxEntity;
        entity_id: string;
        op: OutboxOp;
        payload: string;
        attempted_at: number | null;
      }>(
        "SELECT id, entity, entity_id, op, payload, attempted_at FROM outbox WHERE space = ? ORDER BY id",
        ctx.space,
      )
      .map((r) => ({
        id: r.id,
        entity: r.entity,
        entityId: r.entity_id,
        op: r.op,
        payload: JSON.parse(r.payload) as Record<string, unknown>,
        attempted: r.attempted_at !== null,
        gone: false,
        changed: false,
      }));

    // The row later rows of the same entity may fold into, by entity.
    const heads = new Map<string, number>();
    const key = (r: Row) => `${r.entity}:${r.entityId}`;
    /** Whether a live row strictly between i and j creates or restores one of the folders. */
    const madeBetween = (i: number, j: number, folders: string[]) =>
      folders.length > 0 &&
      rows
        .slice(i + 1, j)
        .some(
          (b) =>
            !b.gone &&
            b.entity === "folder" &&
            (b.op === "create" || b.op === "restore") &&
            folders.includes(b.entityId),
        );

    // Deletes of never-sent entities, held until a restore cancels them, by entity.
    const heldDeletes = new Map<string, number>();
    const dropAll = (k: string) => {
      for (const x of rows) if (!x.attempted && key(x) === k) x.gone = true;
      heads.delete(k);
      heldDeletes.delete(k);
    };

    rows.forEach((r, j) => {
      if (r.attempted) {
        heads.delete(key(r)); // nothing may be folded across a row the server has seen
        return;
      }
      const i = heads.get(key(r));
      const h = i === undefined ? undefined : rows[i];
      if (i === undefined || h === undefined || h.gone || h.attempted) {
        heads.set(key(r), j);
        return;
      }
      if ((h.op === "create" || isPatch(h.op)) && isPatch(r.op)) {
        if (madeBetween(i, j, needs(r))) {
          heads.set(key(r), j);
          return;
        }
        h.payload = { ...h.payload, ...r.payload };
        if (h.op === "move" && r.op === "update") h.op = "update";
        h.changed = true;
        r.gone = true;
        return;
      }
      if (h.op === "create" && r.op === "delete") {
        // Never sent and now deleted: held, because a later restore brings it back (then the
        // server only needs the create); if nothing restores it, nothing is sent at all.
        heldDeletes.set(key(r), j);
        return;
      }
      if (h.op === "create" && r.op === "restore" && heldDeletes.has(key(r))) {
        rows[heldDeletes.get(key(r))!]!.gone = true;
        heldDeletes.delete(key(r));
        r.gone = true;
        // A restore that put it at the top level (its folder is binned) keeps that in the create.
        for (const k of ["folderId", "parentId"]) {
          if (k in r.payload) {
            h.payload = { ...h.payload, [k]: r.payload[k] };
            h.changed = true;
          }
        }
        return;
      }
      if (h.op === "create" && r.op === "purge") {
        dropAll(key(r));
        return;
      }
      if (h.op === "delete" && r.op === "restore") {
        h.gone = true;
        if ("folderId" in r.payload || "parentId" in r.payload) {
          // The restore put it at the top level (its folder is binned): keep that as a move.
          r.op = "move";
          r.changed = true;
          heads.set(key(r), j);
        } else {
          r.gone = true;
          heads.delete(key(r));
        }
        return;
      }
      if (h.op === "delete" && r.op === "purge") {
        h.gone = true;
        heads.set(key(r), j);
        return;
      }
      heads.set(key(r), j);
    });

    // Created and deleted without ever being sent: the server needs to hear nothing about it.
    for (const k of [...heldDeletes.keys()]) dropAll(k);

    let changed = false;
    for (const r of rows) {
      if (r.gone || r.changed) changed = true;
      if (r.gone) ctx.db.run("DELETE FROM outbox WHERE id = ?", r.id);
      else if (r.changed) {
        ctx.db.run(
          "UPDATE outbox SET op = ?, payload = ? WHERE id = ?",
          r.op,
          JSON.stringify(r.payload),
          r.id,
        );
      }
    }
    return changed;
  });
}
