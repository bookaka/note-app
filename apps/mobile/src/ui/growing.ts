/**
 * A long list inside a scroll view is drawn a part at a time: the first rows at once, more as the end
 * comes near. (Drawing a thousand rows before the first is shown makes the screen open slowly.)
 */
import { useState } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

export const FIRST_ROWS = 40;
const MORE_ROWS = 60;

/** Whether less than two screens are left below what is shown. */
export function nearEnd(e: { offset: number; screen: number; content: number }): boolean {
  return e.content - e.offset - e.screen < 2 * e.screen;
}

/** How many rows to draw. `list` names the list: another one starts from the top again. */
export function useGrowing(total: number, list: string) {
  const [state, setState] = useState({ list, rows: FIRST_ROWS });
  const rows = state.list === list ? state.rows : FIRST_ROWS;
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
    if (
      rows < total &&
      nearEnd({
        offset: contentOffset.y,
        screen: layoutMeasurement.height,
        content: contentSize.height,
      })
    ) {
      setState({ list, rows: rows + MORE_ROWS });
    }
  };
  return { rows, onScroll };
}
