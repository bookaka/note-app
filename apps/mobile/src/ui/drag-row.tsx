/**
 * A row of a short list that can be held and dragged up or down. The list is put in its new order as
 * the row passes its neighbours, so what is seen while dragging is what is kept.
 */
import * as Haptics from "expo-haptics";
import { type ReactNode, useRef, useState } from "react";
import { View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { usePalette } from "./theme";

export function DragRow({
  index,
  count,
  onMove,
  children,
}: {
  index: number;
  count: number;
  onMove: (from: number, to: number) => void;
  children: ReactNode;
}) {
  const p = usePalette();
  const height = useRef(0);
  const at = useRef(index);
  at.current = index;
  /** Where the row was picked up; the finger's way is counted from there. */
  const from = useRef(index);
  const [offset, setOffset] = useState<number | null>(null);
  const pan = Gesture.Pan()
    .runOnJS(true)
    .activateAfterLongPress(250)
    .onStart(() => {
      from.current = at.current;
      setOffset(0);
      void Haptics.selectionAsync().catch(() => undefined);
    })
    .onUpdate((e) => {
      const h = height.current;
      if (h === 0) return;
      const to = Math.max(0, Math.min(count - 1, from.current + Math.round(e.translationY / h)));
      if (to !== at.current) {
        onMove(at.current, to);
        at.current = to;
      }
      setOffset(e.translationY - (to - from.current) * h);
    })
    .onFinalize(() => setOffset(null));
  return (
    <GestureDetector gesture={pan}>
      <View
        onLayout={(e) => {
          height.current = e.nativeEvent.layout.height;
        }}
        style={
          offset === null
            ? undefined
            : {
                transform: [{ translateY: offset }],
                zIndex: 10,
                elevation: 4,
                backgroundColor: p.fill,
              }
        }
      >
        {children}
      </View>
    </GestureDetector>
  );
}
