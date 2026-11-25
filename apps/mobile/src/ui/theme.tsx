/**
 * The look of the app (P14): a quiet palette with one accent, in a light and a dark version. The
 * person chooses "same as the phone", light or dark in Settings; every screen takes its colors
 * from usePalette(), never from literals.
 */
import { createContext, type ReactNode, useContext } from "react";
import { useColorScheme } from "react-native";
import type { ThemeSetting } from "../store";
import { useStoreQuery } from "../store/provider";

export interface Palette {
  dark: boolean;
  /** Screen background. */
  bg: string;
  /** Soft color wash at the top of a screen (glass shows it through). */
  glow: string;
  /** Cards and list groups. */
  surface: string;
  /** A slightly raised or sunken fill (chips, segmented controls, inputs). */
  fill: string;
  text: string;
  /** Secondary text that must stay easy to read (note previews). */
  textSoft: string;
  textMuted: string;
  textFaint: string;
  accent: string;
  accentSoft: string;
  /** Text on top of the accent color. */
  onAccent: string;
  danger: string;
  dangerSoft: string;
  warn: string;
  success: string;
  hairline: string;
  /** The outline of an input or a plain button. */
  border: string;
  scrim: string;
  /** Glass tint (the translucent fill under the rim). */
  glassTint: string;
  /** Rim colors, light to dark: top-left highlight, mid, bottom-right reflection. */
  rimHi: string;
  rimLo: string;
  shadow: string;
}

export const lightPalette: Palette = {
  dark: false,
  bg: "#F4F4F7",
  glow: "#D9DBF6",
  surface: "#FFFFFF",
  fill: "rgba(20,20,40,0.06)",
  text: "#15161A",
  textSoft: "#3F4350",
  textMuted: "#6B6F7B",
  textFaint: "#8B8F9A",
  accent: "#4A55B8",
  accentSoft: "rgba(74,85,184,0.10)",
  onAccent: "#FFFFFF",
  danger: "#B4463B",
  dangerSoft: "rgba(180,70,59,0.08)",
  warn: "#B7791F",
  success: "#2F7D5B",
  hairline: "rgba(20,20,40,0.08)",
  border: "rgba(20,20,40,0.18)",
  scrim: "rgba(20,20,40,0.28)",
  glassTint: "rgba(255,255,255,0.55)",
  rimHi: "rgba(255,255,255,1)",
  rimLo: "rgba(200,203,230,0.6)",
  shadow: "rgba(20,20,40,0.16)",
};

export const darkPalette: Palette = {
  dark: true,
  bg: "#0E0F13",
  glow: "#2A2D55",
  surface: "#22242C",
  fill: "rgba(255,255,255,0.08)",
  text: "#F2F3F7",
  textSoft: "#D8DBE6",
  textMuted: "#B8BCCB",
  textFaint: "#9096A6",
  accent: "#97A1F5",
  accentSoft: "rgba(151,161,245,0.18)",
  onAccent: "#101226",
  danger: "#F08A7E",
  dangerSoft: "rgba(240,138,126,0.14)",
  warn: "#E0B15C",
  success: "#6CC9A0",
  hairline: "rgba(255,255,255,0.12)",
  border: "rgba(255,255,255,0.2)",
  scrim: "rgba(0,0,0,0.5)",
  glassTint: "rgba(40,42,52,0.55)",
  rimHi: "rgba(255,255,255,0.26)",
  rimLo: "rgba(255,255,255,0.05)",
  shadow: "rgba(0,0,0,0.5)",
};

/** The palette for a setting and the phone's own scheme. */
export function choosePalette(
  setting: string | null,
  phone: "light" | "dark" | null | undefined,
): Palette {
  if (setting === "light") return lightPalette;
  if (setting === "dark") return darkPalette;
  return phone === "dark" ? darkPalette : lightPalette;
}

const PaletteContext = createContext<Palette>(lightPalette);

/** Gives every screen the palette; read once here so a text field does not each watch the store. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const setting = useStoreQuery((s) => s.getSetting("theme"));
  const phone = useColorScheme();
  return (
    <PaletteContext.Provider value={choosePalette(setting, phone)}>
      {children}
    </PaletteContext.Provider>
  );
}

export function usePalette(): Palette {
  return useContext(PaletteContext);
}

export function useThemeSetting(): ThemeSetting {
  const v = useStoreQuery((s) => s.getSetting("theme"));
  return v === "light" || v === "dark" ? v : "system";
}

/** The font family used everywhere (a system font, so Vietnamese diacritics always render). */
export const FONT = undefined;

export const radius = { card: 18, sheet: 30, chip: 16, pill: 999 } as const;
