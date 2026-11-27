/**
 * Liquid glass (P14). On iOS 26 and later the system's own glass (expo-glass-effect) is used: it
 * bends the light of what is behind it. On older iOS the system blur is used. On Android the glass
 * is built from a translucent tint, a bright reflective rim that fades from the top left to the
 * bottom right, and an inner glow and shadow (Android's native blur of a target view crashed the
 * renderer when screens changed, so it is not used). Glass is for what floats (the tab bar, the
 * quick-add bar, sheets, round buttons), never for list rows.
 */
import { BlurView } from "expo-blur";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { type ReactNode, useId, useState } from "react";
import { type LayoutChangeEvent, Platform, StyleSheet, View, type ViewStyle } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { usePalette } from "./theme";

const nativeGlass = Platform.OS === "ios" && isLiquidGlassAvailable();

/** "rgba(r, g, b, a)" as a plain color and its opacity (the SVG stops ignore alpha in a color). */
function split(color: string): { color: string; opacity: number } {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(color);
  if (!m) return { color, opacity: 1 };
  return { color: `rgb(${m[1]},${m[2]},${m[3]})`, opacity: m[4] === undefined ? 1 : Number(m[4]) };
}

function Rim({
  w,
  h,
  radius,
  hi,
  lo,
  id,
}: {
  w: number;
  h: number;
  radius: number;
  hi: string;
  lo: string;
  id: string;
}) {
  if (w === 0 || h === 0) return null;
  const top = split(hi);
  const bottom = split(lo);
  return (
    <Svg width={w} height={h} style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={top.color} stopOpacity={top.opacity} />
          <Stop offset="0.4" stopColor={top.color} stopOpacity={top.opacity * 0.15} />
          <Stop offset="0.72" stopColor={bottom.color} stopOpacity={bottom.opacity} />
          <Stop offset="1" stopColor={top.color} stopOpacity={top.opacity} />
        </LinearGradient>
      </Defs>
      <Rect
        x={0.75}
        y={0.75}
        width={w - 1.5}
        height={h - 1.5}
        rx={Math.max(0, radius - 0.75)}
        ry={Math.max(0, radius - 0.75)}
        fill="none"
        stroke={`url(#${id})`}
        strokeWidth={1.5}
      />
    </Svg>
  );
}

export interface GlassProps {
  radius?: number;
  style?: ViewStyle | ViewStyle[];
  children?: ReactNode;
  /** A raised piece inside glass (the selected tab): brighter and more opaque. */
  raised?: boolean;
  /** More opaque, for sheets that carry text over busy content. */
  dense?: boolean;
  /** Reacts to touch with the system's glass animation (iOS 26). */
  interactive?: boolean;
}

export function Glass({
  radius = 24,
  style,
  children,
  raised = false,
  dense = false,
  interactive = false,
}: GlassProps) {
  const p = usePalette();
  const id = `rim${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [size, setSize] = useState({ w: 0, h: 0 });
  const onLayout = (e: LayoutChangeEvent) =>
    setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });

  if (nativeGlass) {
    return (
      <GlassView
        glassEffectStyle="regular"
        isInteractive={interactive}
        colorScheme={p.dark ? "dark" : "light"}
        style={[{ borderRadius: radius, overflow: "hidden" }, style]}
      >
        {children}
      </GlassView>
    );
  }

  const tint = raised
    ? p.dark
      ? "rgba(255,255,255,0.16)"
      : "rgba(255,255,255,0.92)"
    : p.glassTint;
  return (
    <View
      onLayout={onLayout}
      style={[
        {
          borderRadius: radius,
          overflow: "hidden",
          shadowColor: p.shadow,
          shadowOpacity: raised ? 0.35 : 0.6,
          shadowRadius: raised ? 10 : 24,
          shadowOffset: { width: 0, height: raised ? 3 : 10 },
          elevation: raised ? 0 : 8,
        },
        style,
      ]}
    >
      {!raised && Platform.OS === "ios" && (
        <BlurView tint={p.dark ? "dark" : "light"} intensity={55} style={StyleSheet.absoluteFill} />
      )}
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundColor:
              Platform.OS === "android" && !raised
                ? p.dark
                  ? `rgba(34,36,46,${dense ? 0.98 : 0.96})`
                  : `rgba(252,252,254,${dense ? 0.98 : 0.94})`
                : tint,
          },
        ]}
      />
      <Rim id={id} w={size.w} h={size.h} radius={radius} hi={p.rimHi} lo={p.rimLo} />
      {children}
    </View>
  );
}
