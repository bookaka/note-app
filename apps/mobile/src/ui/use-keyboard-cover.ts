import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Keyboard, type View } from "react-native";

/**
 * How many pixels of the bottom of a screen the keyboard covers. On a recent Android the window does
 * not shrink for the keyboard, so it sits over whatever is at the bottom (a text field); where the
 * window did shrink the part covered is 0. Put `ref` on the screen's root view and pad its bottom by
 * `covered`.
 */
export function useKeyboardCover() {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [covered, setCovered] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = Keyboard.addListener("keyboardDidShow", (e) => {
      timer = setTimeout(() => {
        ref.current?.measureInWindow((_x, y, _w, h) => {
          setCovered(Math.max(0, Math.round(y + h - e.endCoordinates.screenY)));
        });
      }, 60);
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => setCovered(0));
    return () => {
      clearTimeout(timer);
      show.remove();
      hide.remove();
    };
  }, []);
  return { ref, covered };
}
