/**
 * A colour and an icon for a note or a folder, the person's own: kept per id and synced as items of
 * kind "style". Either part may be empty, but not both (then there is no style).
 */
import type { StoreContext } from "./context";
import { recordItem } from "./items";

export const STYLE_COLORS = [
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
  "gray",
] as const;
export type StyleColor = (typeof STYLE_COLORS)[number];

export interface Style {
  color: StyleColor | "";
  icon: string;
}

/** The icons to pick from (any emoji is accepted, up to eight characters). */
export const STYLE_ICONS = [
  "📚",
  "📝",
  "💡",
  "⭐",
  "🎯",
  "📌",
  "🔥",
  "✅",
  "🏠",
  "💼",
  "🎓",
  "🧠",
  "💰",
  "🛒",
  "✈️",
  "🍳",
  "🏃",
  "❤️",
  "🎵",
  "🔧",
  "📅",
  "🌱",
  "🧾",
  "🗂️",
];

export function isStyle(color: string, icon: string): boolean {
  const colorOk = color === "" || (STYLE_COLORS as readonly string[]).includes(color);
  return colorOk && [...icon].length <= 8 && icon.length <= 64 && (color !== "" || icon !== "");
}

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
