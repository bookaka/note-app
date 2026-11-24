/** The user's own note templates (P11), on this device: a name and a body (a Yjs state). */
import type { StoreContext } from "./context";
import { recordItem } from "./items";
import { cleanTitle } from "./text";

export interface Template {
  id: string;
  name: string;
  createdAt: number;
}

export function listTemplates(ctx: StoreContext): Template[] {
  return ctx.db
    .all<{ id: string; name: string; created_at: number }>(
      "SELECT id, name, created_at FROM templates WHERE space = ? ORDER BY name COLLATE NOCASE, id",
      ctx.space,
    )
    .map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at }));
}

export function saveTemplate(ctx: StoreContext, name: string, body: Uint8Array): Template {
  const id = ctx.newId();
  const clean = cleanTitle(name.trim()) || "Template";
  const t = ctx.now();
  ctx.db.tx(() => {
    ctx.db.run(
      "INSERT INTO templates (id, space, name, body, created_at) VALUES (?, ?, ?, ?, ?)",
      id,
      ctx.space,
      clean,
      body,
      t,
    );
    recordItem(ctx, "template", id); // synced to the person's other devices (P12)
  });
  return { id, name: clean, createdAt: t };
}

export function deleteTemplate(ctx: StoreContext, id: string): void {
  ctx.db.tx(() => {
    if (ctx.db.run("DELETE FROM templates WHERE id = ? AND space = ?", id, ctx.space).changes > 0) {
      recordItem(ctx, "template", id);
    }
  });
}

export function templateBody(ctx: StoreContext, id: string): Uint8Array | undefined {
  const r = ctx.db.get<{ body: Uint8Array }>(
    "SELECT body FROM templates WHERE id = ? AND space = ?",
    id,
    ctx.space,
  );
  return r ? new Uint8Array(r.body) : undefined;
}
