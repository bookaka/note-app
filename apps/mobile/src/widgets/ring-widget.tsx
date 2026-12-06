/**
 * The progress-ring widget (2 x 2): how many of today's tasks are done, as a ring. A tap opens the
 * app. It reads the same snapshot as the list widget.
 */
import { FlexWidget, SvgWidget, TextWidget } from "react-native-android-widget";
import type { WidgetSnapshot } from "../widget-data";

export const RING_WIDGET_NAME = "TodayRing";

/** The ring as an SVG (pink arc on a light track). */
export function ringSvg(done: number, total: number): string {
  const r = 34;
  const c = 2 * Math.PI * r;
  const f = total === 0 ? 0 : Math.min(1, done / total);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="84" height="84" viewBox="0 0 84 84">` +
    `<circle cx="42" cy="42" r="${r}" fill="none" stroke="#ebe6ef" stroke-width="9"/>` +
    (f > 0
      ? `<circle cx="42" cy="42" r="${r}" fill="none" stroke="#ff5c93" stroke-width="9" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - f)).toFixed(1)}" transform="rotate(-90 42 42)"/>`
      : "") +
    `</svg>`
  );
}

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
        <FlexWidget
          style={{ width: 84, height: 84, alignItems: "center", justifyContent: "center" }}
        >
          <SvgWidget svg={ringSvg(done, total)} style={{ width: 84, height: 84 }} />
          <TextWidget
            text={`${done}/${total}`}
            style={{ fontSize: 17, fontWeight: "700", color: "#121016" }}
          />
        </FlexWidget>
      )}
    </FlexWidget>
  );
}
