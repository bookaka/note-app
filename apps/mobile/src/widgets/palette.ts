/**
 * The widgets' colors, a light and a dark set taken from the app's palette (ui/theme.tsx). Android
 * draws the dark set when the phone is in dark mode. Kept apart from theme.tsx so the widget task
 * does not pull in the app's store provider.
 */
type Hex = `#${string}`;

export interface WidgetPalette {
  dark: boolean;
  card: Hex;
  line: Hex;
  row: Hex;
  rowLate: Hex;
  text: Hex;
  muted: Hex;
  ink: Hex;
  onInk: Hex;
  pink: Hex;
  violet: Hex;
  danger: Hex;
  track: Hex;
}

export const widgetLight: WidgetPalette = {
  dark: false,
  card: "#FFFFFF",
  line: "#EBE6EF",
  row: "#F6F3F8",
  rowLate: "#FDF1F2",
  text: "#121016",
  muted: "#6B6577",
  ink: "#121016",
  onInk: "#FFFFFF",
  pink: "#FF5C93",
  violet: "#6D28D9",
  danger: "#C42B38",
  track: "#EBE6EF",
};

export const widgetDark: WidgetPalette = {
  dark: true,
  card: "#1F1C26",
  line: "#2E2A37",
  row: "#2A2633",
  rowLate: "#3A1F27",
  text: "#F4F1F7",
  muted: "#A9A1B5",
  ink: "#FFFFFF",
  onInk: "#121016",
  pink: "#FF5C93",
  violet: "#C4B5FD",
  danger: "#FF7A85",
  track: "#3A3544",
};
