/** One icon set for the whole app (Feather: thin, rounded strokes that match the glass look). */
import Feather from "@expo/vector-icons/Feather";
import type { ComponentProps } from "react";

export type IconName = ComponentProps<typeof Feather>["name"];

export function Icon(p: { name: IconName; size?: number; color: string }) {
  return <Feather name={p.name} size={p.size ?? 20} color={p.color} accessible={false} />;
}
