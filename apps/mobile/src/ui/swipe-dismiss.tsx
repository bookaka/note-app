/**
 * Dragging a modal down closes it, like a native sheet. A modal's content is wrapped in
 * SwipeDownModal; it follows the finger and fades, and goes when it is dragged far enough or flicked.
 * By default the whole content is the place to grab. A modal that scrolls grabs only by its handle:
 * it passes `handleOnly` and wraps its header (or a GrabHandle) in GrabArea.
 */
import { createContext, useContext, type ReactNode } from "react";
import { Keyboard, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, {
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { usePalette } from "./theme";

type Pan = ReturnType<typeof Gesture.Pan>;

const PanContext = createContext<Pan | null>(null);

const hideKeyboard = () => Keyboard.dismiss();

export function SwipeDownModal({
  onClose,
  handleOnly = false,
  children,
}: {
  onClose: () => void;
  handleOnly?: boolean;
  children: ReactNode;
}) {
  const { height } = useWindowDimensions();
  const drag = useSharedValue(0);
  const pan = Gesture.Pan()
    .activeOffsetY(8)
    .failOffsetX([-24, 24])
    .onStart(() => {
      runOnJS(hideKeyboard)();
    })
    .onUpdate((e) => {
      drag.value = Math.max(0, e.translationY);
    })
    .onEnd((e) => {
      if (e.translationY > 90 || e.velocityY > 900) {
        drag.value = withTiming(height, { duration: 170 }, (finished) => {
          if (finished) runOnJS(onClose)();
        });
      } else {
        drag.value = withSpring(0, { damping: 22, stiffness: 260 });
      }
    });
  const style = useAnimatedStyle(() => ({
    flex: 1,
    transform: [{ translateY: drag.value }],
    opacity: interpolate(drag.value, [0, height * 0.5], [1, 0.2], "clamp"),
  }));
  const content = <Animated.View style={style}>{children}</Animated.View>;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <PanContext.Provider value={pan}>
        {handleOnly ? content : <GestureDetector gesture={pan}>{content}</GestureDetector>}
      </PanContext.Provider>
    </GestureHandlerRootView>
  );
}

/** The part of a scrolling modal that can be grabbed (inside a SwipeDownModal with handleOnly). */
export function GrabArea({ children }: { children: ReactNode }) {
  const pan = useContext(PanContext);
  if (!pan) return <>{children}</>;
  return (
    <GestureDetector gesture={pan}>
      <View collapsable={false}>{children}</View>
    </GestureDetector>
  );
}

/** The small bar that shows a modal can be dragged. */
export function GrabHandle() {
  const p = usePalette();
  return (
    <View
      accessibilityElementsHidden
      style={{
        alignSelf: "center",
        width: 36,
        height: 5,
        borderRadius: 3,
        backgroundColor: p.hairline,
        marginVertical: 8,
      }}
    />
  );
}
