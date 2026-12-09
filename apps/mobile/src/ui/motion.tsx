/**
 * Motion for the screens: short, soft and purposeful (the usual rules of thumb: about 300 ms to
 * come in, 150 ms to go out, a short stagger so a list reads top to bottom, a spring where a
 * control answers a touch). A screen fades up when shown, rows ease in one after another and the
 * rest settle into place when one comes or goes; a press gives a little before the action.
 * Reanimated follows the phone's "reduce motion" setting, so people who ask for less get none.
 */
import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import Animated, { Easing, FadeOut, Keyframe, LinearTransition } from "react-native-reanimated";

const rise = (distance: number) =>
  new Keyframe({
    0: { opacity: 0, transform: [{ translateY: distance }] },
    100: {
      opacity: 1,
      transform: [{ translateY: 0 }],
      easing: Easing.out(Easing.cubic),
    },
  });

const rowIn = rise(18);
const screenIn = rise(12);

/** A list row or block that eases in (a little later for each one, at most the first eight). */
export function Appear({
  children,
  index = 0,
  style,
}: {
  children: ReactNode;
  index?: number;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Animated.View
      entering={rowIn.duration(420).delay(Math.min(index, 8) * 55)}
      exiting={FadeOut.duration(160)}
      layout={LinearTransition.duration(260)}
      style={style}
    >
      {children}
    </Animated.View>
  );
}

/** A whole screen fades up when it is shown. */
export function FadeScreen({
  children,
  style,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Animated.View entering={screenIn.duration(340)} style={[{ flex: 1 }, style]}>
      {children}
    </Animated.View>
  );
}

/** The style of a Pressable that answers a press. */
export function pressable(base: StyleProp<ViewStyle>) {
  return ({ pressed }: { pressed: boolean }): StyleProp<ViewStyle> => [
    base,
    pressed ? { opacity: 0.88, transform: [{ scale: 0.985 }] } : null,
  ];
}
