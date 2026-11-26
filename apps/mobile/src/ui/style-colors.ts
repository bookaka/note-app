/** The colours a note or a folder can have, as they look in the app. */
import type { StyleColor } from "../store";

export const STYLE_HEX: Record<StyleColor, string> = {
  red: "#E5564A",
  orange: "#EE8A3C",
  yellow: "#E0B15C",
  green: "#4FB783",
  teal: "#2FB5B0",
  blue: "#5B8DEF",
  purple: "#9B7BE8",
  pink: "#E36FA6",
  gray: "#8A8FA0",
};

/** The tint behind an icon, and the icon's colour, for a style (or the app's accent when none). */
export function tintOf(color: string): string | null {
  return (STYLE_HEX as Record<string, string>)[color] ?? null;
}
