/**
 * A colour and an icon for a note or a folder, the person's own: kept per id and synced as items of
 * kind "style". Either part may be empty, but not both (then there is no style).
 */
import type { StoreContext } from "./context";
import { recordItem } from "./items";
import { isStyle, type Style } from "./style-rules";

export { STYLE_COLORS, STYLE_ICONS, isStyle } from "./style-rules";
export type { Style, StyleColor } from "./style-rules";

/** Sets or, with null (or an empty style), clears the style of a note or a folder. */
export function setStyle(ctx: StoreContext, id: string, style: Style | null): void {
  ctx.db.tx(() => {
    if (style && isStyle(style.color, style.icon)) {
      ctx.db.run(
        `INSERT INTO item_styles (space, id, color, icon) VALUES (?, ?, ?, ?)
         ON CONFLICT (space, id) DO UPDATE SET color = excluded.color, icon = excluded.icon`,
        ctx.space,
        id,
        style.color,
        style.icon,
      );
    } else {
      ctx.db.run("DELETE FROM item_styles WHERE id = ? AND space = ?", id, ctx.space);
    }
    recordItem(ctx, "style", id);
  });
}

/** Every style of this account, by id. */
export function listStyles(ctx: StoreContext): Record<string, Style> {
  const out: Record<string, Style> = {};
  for (const r of ctx.db.all<{ id: string; color: string; icon: string }>(
    "SELECT id, color, icon FROM item_styles WHERE space = ?",
    ctx.space,
  )) {
    out[r.id] = { color: r.color as Style["color"], icon: r.icon };
  }
  return out;
}
