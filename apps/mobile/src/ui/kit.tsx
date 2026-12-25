/** Small building blocks shared by the screens (P14). */
import * as Haptics from "expo-haptics";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Pressable, StyleSheet, type TextStyle, View, type ViewStyle } from "react-native";
import { Text } from "./text";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient as SvgGradient, Rect, Stop } from "react-native-svg";
import { Glass } from "./glass";
import { FadeScreen } from "./motion";
import { Icon, type IconName } from "./icon";
import { usePalette } from "./theme";

const WASH_HEIGHT = 340;

/** A screen: the background color with a soft wash of accent color at the top. */
export function Screen({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const p = usePalette();
  const id = `wash${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <View style={[{ flex: 1, backgroundColor: p.bg }, style]}>
      <Svg pointerEvents="none" width="100%" height={WASH_HEIGHT} style={styles.wash}>
        <Defs>
          <SvgGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={p.glow} />
            <Stop offset="1" stopColor={p.bg} />
          </SvgGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height={WASH_HEIGHT} fill={`url(#${id})`} />
      </Svg>
      <FadeScreen>{children}</FadeScreen>
    </View>
  );
}

export function Card({
  children,
  style,
  hidden,
}: {
  children: ReactNode;
  style?: ViewStyle;
  /** Folded away: nothing is drawn. */
  hidden?: boolean;
}) {
  const p = usePalette();
  if (hidden) return null;
  return (
    <View
      style={[
        {
          backgroundColor: p.surface,
          borderRadius: 18,
          overflow: "hidden",
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: p.hairline,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function Divider({ inset = 46 }: { inset?: number }) {
  const p = usePalette();
  return (
    <View
      style={{ height: StyleSheet.hairlineWidth, backgroundColor: p.hairline, marginLeft: inset }}
    />
  );
}

export function SectionLabel({ children, tone }: { children: ReactNode; tone?: "danger" }) {
  const p = usePalette();
  return (
    <Text
      style={{
        fontSize: 13,
        fontWeight: "600",
        letterSpacing: 0.2,
        paddingLeft: 4,
        color: tone === "danger" ? p.danger : p.textMuted,
      }}
    >
      {children}
    </Text>
  );
}

export function Title({ children, style }: { children: ReactNode; style?: TextStyle }) {
  const p = usePalette();
  return (
    <Text
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.7}
      style={[{ fontSize: 32, fontWeight: "700", letterSpacing: -0.8, color: p.text }, style]}
    >
      {children}
    </Text>
  );
}

/**
 * The same empty page everywhere: a soft round icon, what is missing, one line of help and, when
 * there is something to do about it, one button.
 */
export function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon: IconName;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  const p = usePalette();
  return (
    <View style={{ alignItems: "center", paddingHorizontal: 32, paddingTop: 72, gap: 8 }}>
      <View
        style={{
          width: 64,
          height: 64,
          borderRadius: 32,
          backgroundColor: p.accentSoft,
          alignItems: "center",
          justifyContent: "center",
          marginBottom: 8,
        }}
      >
        <Icon name={icon} size={28} color={p.pinkText} />
      </View>
      <Text style={{ fontSize: 17, fontWeight: "600", color: p.text, textAlign: "center" }}>
        {title}
      </Text>
      {hint ? (
        <Text style={{ fontSize: 14, lineHeight: 20, color: p.textMuted, textAlign: "center" }}>
          {hint}
        </Text>
      ) : null}
      {action ? <View style={{ marginTop: 16 }}>{action}</View> : null}
    </View>
  );
}

/**
 * The one button shape: a 48 high pill. "primary" is the ink (one per screen), "secondary" a soft
 * fill, "danger" the same fill with red text. A disabled one keeps its shape and fades.
 */
export function Button({
  label,
  onPress,
  variant = "primary",
  disabled,
  icon,
  compact,
}: {
  label: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  icon?: IconName;
  compact?: boolean;
}) {
  const p = usePalette();
  const bg = variant === "primary" ? p.accent : p.fill;
  const fg = variant === "primary" ? p.onAccent : variant === "danger" ? p.danger : p.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => ({
        height: compact ? 36 : 48,
        paddingHorizontal: compact ? 14 : 22,
        borderRadius: compact ? 18 : 24,
        flexDirection: "row",
        gap: 8,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: bg,
        opacity: disabled ? 0.4 : pressed ? 0.85 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={compact ? 15 : 18} color={fg} /> : null}
      <Text style={{ fontSize: compact ? 13 : 15, fontWeight: "600", color: fg }}>{label}</Text>
    </Pressable>
  );
}

/** The round tick of a task: empty ring, or filled with a check when done. */
export function Check({
  done,
  onPress,
  tone,
  size = 22,
  label,
}: {
  done: boolean;
  onPress?: () => void;
  tone?: "danger" | "accent";
  size?: number;
  label: string;
}) {
  const p = usePalette();
  const ring = tone === "danger" ? p.danger : tone === "accent" ? p.accent : p.textFaint;
  // The tick pops when it turns done (not when a list first shows a done task).
  const scale = useSharedValue(1);
  const was = useRef(done);
  useEffect(() => {
    if (done && !was.current) {
      scale.value = withSequence(
        withTiming(1.22, { duration: 110 }),
        withTiming(1, { duration: 140 }),
      );
    }
    was.current = done;
  }, [done, scale]);
  const pop = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Pressable
      onPress={() => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
        onPress?.();
      }}
      hitSlop={10}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: done }}
      accessibilityLabel={label}
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: done ? 2 : 1.6,
        borderColor: done ? "#121016" : ring,
        backgroundColor: done ? p.pink : "transparent",
        alignItems: "center",
        justifyContent: "center",
        marginTop: 1,
      }}
    >
      <Animated.View style={[{ alignItems: "center", justifyContent: "center" }, pop]}>
        {done && <Icon name="check" size={size * 0.62} color="#121016" />}
      </Animated.View>
    </Pressable>
  );
}

export function Chip({
  label,
  accessibilityLabel,
  selected,
  onPress,
}: {
  label: string;
  /** What a screen reader says when the label alone is not enough. */
  accessibilityLabel?: string;
  selected?: boolean;
  onPress?: () => void;
}) {
  const p = usePalette();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: !!selected }}
      style={{
        height: 32,
        paddingHorizontal: 14,
        borderRadius: 16,
        justifyContent: "center",
        backgroundColor: selected ? p.accent : p.fill,
      }}
    >
      <Text
        style={{
          fontSize: 13,
          fontWeight: selected ? "600" : "500",
          color: selected ? p.onAccent : p.text,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** A segmented control on glass: the chosen segment is a raised piece of glass. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  const p = usePalette();
  const [width, setWidth] = useState(0);
  const segment = Math.max(0, (width - 8) / options.length);
  const index = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  // The raised thumb slides to the chosen option.
  const x = useSharedValue(0);
  useEffect(() => {
    x.value = withSpring(index * segment, { damping: 22, stiffness: 260, mass: 0.8 });
  }, [index, segment, x]);
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return (
    <Glass radius={21} style={{ height: 42 }}>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        style={{ flex: 1, flexDirection: "row", padding: 4 }}
      >
        {segment > 0 && (
          <Animated.View
            pointerEvents="none"
            style={[{ position: "absolute", left: 4, top: 4, bottom: 4, width: segment }, thumb]}
          >
            <Glass radius={17} raised style={{ flex: 1 }}>
              <View style={{ flex: 1 }} />
            </Glass>
          </Animated.View>
        )}
        {options.map((o) => {
          const on = o.value === value;
          return (
            <Pressable
              key={o.value}
              onPress={() => onChange(o.value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              style={{ flex: 1, alignItems: "center", justifyContent: "center" }}
            >
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: on ? "700" : "500",
                  color: on ? p.text : p.textMuted,
                }}
                numberOfLines={1}
              >
                {o.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </Glass>
  );
}

/** A round button on glass (account, folders, voice…). */
export function GlassButton({
  icon,
  label,
  onPress,
  size = 42,
  text,
}: {
  icon?: IconName;
  label: string;
  onPress: () => void;
  size?: number;
  text?: string;
}) {
  const p = usePalette();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={6}>
      <Glass radius={size / 2} interactive style={{ width: size, height: size }}>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          {icon ? (
            <Icon name={icon} size={size * 0.43} color={p.text} />
          ) : (
            <Text style={{ fontSize: 15, fontWeight: "600", color: p.text }}>{text}</Text>
          )}
        </View>
      </Glass>
    </Pressable>
  );
}

/** A small label with a colored soft background (time, list, priority). */
export function Pill({
  label,
  tone = "muted",
}: {
  label: string;
  tone?: "accent" | "muted" | "warn" | "danger";
}) {
  const p = usePalette();
  const bg = tone === "accent" ? p.accentSoft : tone === "danger" ? p.dangerSoft : p.fill;
  const fg =
    tone === "accent"
      ? p.accent
      : tone === "danger"
        ? p.danger
        : tone === "warn"
          ? p.warn
          : p.textMuted;
  return (
    <View
      style={{ backgroundColor: bg, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 2 }}
    >
      <Text style={{ fontSize: 12, fontWeight: "600", color: fg }}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wash: { position: "absolute", left: 0, right: 0, top: 0 },
});
