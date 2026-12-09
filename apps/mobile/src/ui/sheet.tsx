/**
 * A bottom sheet on glass over a scrim (P14). Tapping the scrim closes it, and so does dragging the
 * sheet down (fast, or far enough): the whole sheet follows the finger, or, when its content scrolls,
 * the grab handle and the space around it do.
 */
import { type ReactNode } from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  FadeIn,
  interpolate,
  runOnJS,
  SlideInDown,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useT } from "../store/provider";
import { Glass } from "./glass";
import { usePalette } from "./theme";

const hideKeyboard = () => Keyboard.dismiss();

export function Sheet({
  children,
  onClose,
  scroll = false,
}: {
  children: ReactNode;
  onClose: () => void;
  /** The content may be taller than the screen: let it scroll. */
  scroll?: boolean;
}) {
  const p = usePalette();
  const { t } = useT();
  const insets = useSafeAreaInsets();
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
  const sheetMove = useAnimatedStyle(() => ({ transform: [{ translateY: drag.value }] }));
  const scrimFade = useAnimatedStyle(() => ({
    opacity: interpolate(drag.value, [0, height * 0.5], [1, 0.15], "clamp"),
  }));
  const handle = (
    <View style={{ paddingVertical: 8 }}>
      <View
        accessibilityElementsHidden
        style={{
          alignSelf: "center",
          width: 36,
          height: 5,
          borderRadius: 3,
          backgroundColor: p.hairline,
        }}
      />
    </View>
  );
  const body = (
    <View style={{ padding: 18, paddingTop: 4, gap: 14 }}>
      {scroll ? <GestureDetector gesture={pan}>{handle}</GestureDetector> : handle}
      {children}
    </View>
  );
  return (
    <View style={styles.root}>
      <Animated.View entering={FadeIn.duration(180)} style={StyleSheet.absoluteFill}>
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: p.scrim }, scrimFade]}
        />
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t("close")}
        />
      </Animated.View>
      <KeyboardAvoidingView behavior="padding" style={styles.keyboard} pointerEvents="box-none">
        <Animated.View entering={SlideInDown.duration(280)}>
          <Animated.View style={sheetMove}>
            <Glass
              radius={30}
              dense
              style={{
                marginHorizontal: 8,
                marginBottom: Math.max(insets.bottom, 8),
                maxHeight: "92%",
              }}
            >
              {scroll ? (
                <ScrollView
                  keyboardShouldPersistTaps="handled"
                  bounces={false}
                  style={{ flexShrink: 1 }}
                >
                  {body}
                </ScrollView>
              ) : (
                <GestureDetector gesture={pan}>{body}</GestureDetector>
              )}
            </Glass>
          </Animated.View>
        </Animated.View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "flex-end" },
  keyboard: { justifyContent: "flex-end" },
});
