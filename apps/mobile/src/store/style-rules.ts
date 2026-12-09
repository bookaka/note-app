/** What a colour and an icon for a note or a folder may be (pure: the item sync and the store both use it). */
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
