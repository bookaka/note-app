/** A bottom sheet on glass over a scrim (P14). Tapping the scrim closes it. */
import { type ReactNode } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, View } from "react-native";
import Animated, { FadeIn, SlideInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useT } from "../store/provider";
import { Glass } from "./glass";
import { usePalette } from "./theme";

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
  const body = (
    <View style={{ padding: 18, paddingTop: 10, gap: 14 }}>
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
      {children}
    </View>
  );
  return (
    <View style={styles.root}>
      <Animated.View
        entering={FadeIn.duration(180)}
        style={[StyleSheet.absoluteFill, { backgroundColor: p.scrim }]}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t("close")}
        />
      </Animated.View>
      <KeyboardAvoidingView behavior="padding" style={styles.keyboard} pointerEvents="box-none">
        <Animated.View entering={SlideInDown.duration(280)}>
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
              body
            )}
          </Glass>
        </Animated.View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "flex-end" },
  keyboard: { justifyContent: "flex-end" },
});
