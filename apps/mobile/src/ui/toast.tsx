/**
 * A short message with one action ("Undo") that floats above the bars for a few seconds. It lives
 * at the root so it outlasts the row or sheet that raised it.
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeInDown, FadeOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text } from "./text";
import { usePalette } from "./theme";

export interface ToastOptions {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Milliseconds before it goes away (default 5000). */
  duration?: number;
}

type Show = (o: ToastOptions) => void;
const Ctx = createContext<Show>(() => undefined);

export const useToast = (): Show => useContext(Ctx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<(ToastOptions & { n: number }) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const count = useRef(0);

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setToast(null);
  }, []);
  const show = useCallback<Show>(
    (o) => {
      if (timer.current) clearTimeout(timer.current);
      count.current += 1;
      setToast({ ...o, n: count.current });
      timer.current = setTimeout(hide, o.duration ?? 5000);
    },
    [hide],
  );
  const value = useMemo(() => show, [show]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {toast && (
        <Animated.View
          key={toast.n}
          entering={FadeInDown.duration(160)}
          exiting={FadeOutDown.duration(120)}
          pointerEvents="box-none"
          style={[styles.wrap, { bottom: insets.bottom + 168 }]}
        >
          <View
            accessibilityLiveRegion="polite"
            style={[styles.box, { backgroundColor: p.text, shadowColor: "#000" }]}
          >
            <Text style={{ color: p.bg, fontSize: 14, flexShrink: 1 }}>{toast.message}</Text>
            {toast.actionLabel && (
              <Pressable
                accessibilityRole="button"
                hitSlop={10}
                onPress={() => {
                  hide();
                  toast.onAction?.();
                }}
              >
                <Text style={{ color: "#9AA4FF", fontWeight: "700", fontSize: 14 }}>
                  {toast.actionLabel}
                </Text>
              </Pressable>
            )}
          </View>
        </Animated.View>
      )}
    </Ctx.Provider>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  box: {
    flexDirection: "row",
    alignItems: "center",
    gap: 18,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 22,
    maxWidth: 440,
    shadowOpacity: 0.2,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
});
