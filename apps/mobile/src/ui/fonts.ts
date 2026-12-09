/**
 * The app's typeface: Plus Jakarta Sans (OFL), which carries every Vietnamese letter with its marks
 * stacked cleanly and reads well in English. React Native picks a font file per weight by family
 * name, so a style's fontWeight is turned into the matching family here.
 */
import type { StyleProp, TextStyle } from "react-native";
import { StyleSheet } from "react-native";

/* eslint-disable @typescript-eslint/no-require-imports -- Metro needs a literal require for each font file */
export const FONT_FILES = {
  "PlusJakartaSans-400": require("../../assets/fonts/PlusJakartaSans_400Regular.ttf"),
  "PlusJakartaSans-500": require("../../assets/fonts/PlusJakartaSans_500Medium.ttf"),
  "PlusJakartaSans-600": require("../../assets/fonts/PlusJakartaSans_600SemiBold.ttf"),
  "PlusJakartaSans-700": require("../../assets/fonts/PlusJakartaSans_700Bold.ttf"),
  "PlusJakartaSans-800": require("../../assets/fonts/PlusJakartaSans_800ExtraBold.ttf"),
};
/* eslint-enable @typescript-eslint/no-require-imports */

/** The family for a fontWeight (a number, a numeric string, "bold" or "normal"). */
export function familyFor(weight: TextStyle["fontWeight"] | undefined): string {
  const w =
    weight === "bold" ? 700 : weight === undefined || weight === "normal" ? 400 : Number(weight);
  const step = w >= 800 ? 800 : w >= 700 ? 700 : w >= 600 ? 600 : w >= 500 ? 500 : 400;
  return `PlusJakartaSans-${step}`;
}

/** A style with its weight moved into the font family (a family the style names itself wins). */
export function withFont(style: StyleProp<TextStyle>): TextStyle {
  const flat = StyleSheet.flatten(style) ?? {};
  if (flat.fontFamily) return flat;
  return { ...flat, fontFamily: familyFor(flat.fontWeight), fontWeight: undefined };
}
