/**
 * Pieces the widgets share: the card, the + button and the check circle. The circle is drawn as a
 * view (not a "○" character, which looks different on every font) inside a larger tap area, so a
 * tap meant for it does not land on the row and open the app instead.
 */
import type { ReactNode } from "react";
import { FlexWidget, SvgWidget } from "react-native-android-widget";
import type { WidgetPalette } from "./palette";

export function Card({
  p,
  children,
  row,
}: {
  p: WidgetPalette;
  children: ReactNode;
  row?: boolean;
}) {
  return (
    <FlexWidget
      style={{
        height: "match_parent",
        width: "match_parent",
        backgroundColor: p.card,
        borderRadius: 22,
        borderWidth: 1,
        borderColor: p.line,
        padding: 14,
        flexDirection: row ? "row" : "column",
        alignItems: row ? "center" : undefined,
      }}
      clickAction="OPEN_APP"
    >
      {children}
    </FlexWidget>
  );
}

const plusSvg = (color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`;

/** The + that opens quick add. */
export function AddButton({ p, size = 32 }: { p: WidgetPalette; size?: number }) {
  return (
    <FlexWidget
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: p.ink,
        alignItems: "center",
        justifyContent: "center",
      }}
      clickAction="OPEN_URI"
      clickActionData={{ uri: "calmnote://quick-add" }}
      accessibilityLabel="+"
    >
      <SvgWidget svg={plusSvg(p.onInk)} style={{ width: size / 2, height: size / 2 }} />
    </FlexWidget>
  );
}

/** The open circle that marks an item done; the tap area is 36 dp around a 20 dp circle. */
export function CheckCircle({
  color,
  clickAction,
  clickActionData,
}: {
  color: `#${string}`;
  clickAction: string;
  clickActionData: Record<string, string>;
}) {
  return (
    <FlexWidget
      style={{ width: 36, height: 36, alignItems: "center", justifyContent: "center" }}
      clickAction={clickAction}
      clickActionData={clickActionData}
    >
      <FlexWidget
        style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: color }}
      />
    </FlexWidget>
  );
}
