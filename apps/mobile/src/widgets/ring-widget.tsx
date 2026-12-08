/**
 * The progress-ring widget (2 x 2): how many of today's tasks are done, as a ring. A tap opens the
 * app. It reads the same snapshot as the list widget.
 */
import { FlexWidget, OverlapWidget, SvgWidget, TextWidget } from "react-native-android-widget";
import type { WidgetSnapshot } from "../widget-data";
import { ringSvg } from "./ring-svg";

export const RING_WIDGET_NAME = "TodayRing";

export function RingWidget({ snapshot }: { snapshot: WidgetSnapshot | null }) {
  const open = snapshot?.tasksOpen ?? snapshot?.tasks?.length ?? 0;
  const done = snapshot?.tasksDone ?? 0;
  const total = done + open;
  return (
    <FlexWidget
      style={{
        height: "match_parent",
        width: "match_parent",
        backgroundColor: "#ffffff",
        borderRadius: 24,
        borderWidth: 2,
        borderColor: "#121016",
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "column",
      }}
      clickAction="OPEN_APP"
    >
      {total === 0 ? (
        <TextWidget text="—" style={{ fontSize: 28, color: "#6b6577" }} />
      ) : (
        // A flex column would put the text under the ring, outside the 84-point box, where it is
        // clipped; the overlap widget stacks the text on top of the ring instead.
        <OverlapWidget style={{ width: 84, height: 84 }}>
          <SvgWidget svg={ringSvg(done, total)} style={{ width: 84, height: 84 }} />
          <FlexWidget
            style={{
              width: "match_parent",
              height: "match_parent",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <TextWidget
              text={`${done}/${total}`}
              style={{ fontSize: 17, fontWeight: "700", color: "#121016" }}
            />
          </FlexWidget>
        </OverlapWidget>
      )}
    </FlexWidget>
  );
}
