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
  /** The ink: primary buttons, selected things, strong lines. */
  accent: string;
  /** The pink wash behind an icon or a tip. Not for what is selected: that is ink (accent, onAccent). */
  accentSoft: string;
  /** calmnote's pink: the hard shadow, ticks, a pinned mark. */
  pink: string;
  /** Pink that can carry text. */
  pinkText: string;
  /** The violet for links, dates and tags. */
  violetText: string;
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
  bg: "#FAF8FB",
  glow: "#FFE6EF",
  surface: "#FFFFFF",
  fill: "#EFEBF2",
  text: "#121016",
  textSoft: "#3A3644",
  textMuted: "#6B6577",
  textFaint: "#645E72",
  accent: "#121016",
  accentSoft: "#FFE1EC",
  pink: "#FF5C93",
  pinkText: "#C2185B",
  violetText: "#6D28D9",
  onAccent: "#FFFFFF",
  danger: "#C42B38",
  dangerSoft: "rgba(196,43,56,0.08)",
  warn: "#B7791F",
  success: "#2F7D5B",
  hairline: "#EBE6EF",
  border: "rgba(18,16,22,0.22)",
  scrim: "rgba(18,16,22,0.3)",
  glassTint: "rgba(255,255,255,0.6)",
  rimHi: "rgba(255,255,255,1)",
  rimLo: "rgba(230,215,225,0.6)",
  shadow: "rgba(40,20,60,0.16)",
};

export const darkPalette: Palette = {
  dark: true,
  bg: "#121016",
  glow: "#3A1A2A",
  surface: "#1F1C26",
  fill: "#2A2633",
  text: "#F4F1F7",
  textSoft: "#D9D4E2",
  textMuted: "#A9A1B5",
  textFaint: "#9C94A9",
  accent: "#FFFFFF",
  accentSoft: "#3A1A2A",
  pink: "#FF5C93",
  pinkText: "#FF8DB5",
  violetText: "#C4B5FD",
  onAccent: "#121016",
  danger: "#FF7A85",
  dangerSoft: "rgba(255,122,133,0.14)",
  warn: "#E0B15C",
  success: "#6CC9A0",
  hairline: "#2E2A37",
  border: "rgba(255,255,255,0.22)",
  scrim: "rgba(0,0,0,0.55)",
  glassTint: "rgba(31,28,38,0.6)",
  rimHi: "rgba(255,255,255,0.26)",
  rimLo: "rgba(255,255,255,0.05)",
  shadow: "rgba(0,0,0,0.55)",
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

/** Shows everything inside it in another palette (the dark focus screen). */
export function PaletteOverride({ palette, children }: { palette: Palette; children: ReactNode }) {
  return <PaletteContext.Provider value={palette}>{children}</PaletteContext.Provider>;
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
