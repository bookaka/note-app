/**
 * The quick-add widget (2 x 2): a tap anywhere opens quick add; its two buttons open quick add
 * already listening, and a new note.
 */
import { FlexWidget, SvgWidget, TextWidget } from "react-native-android-widget";
import { widgetLight, type WidgetPalette } from "./palette";

export const QUICK_WIDGET_NAME = "QuickAdd";

const ICON =
  'width="20" height="20" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
const mic = (c: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${ICON} stroke="${c}"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v4"/><path d="M8 23h8"/></svg>`;
const pen = (c: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${ICON} stroke="${c}"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></svg>`;

function Shortcut({
  svg,
  color,
  uri,
  label,
}: {
  svg: string;
  color: `#${string}`;
  uri: string;
  label: string;
}) {
  return (
    <FlexWidget
      style={{
        flex: 1,
        height: 44,
        borderRadius: 14,
        backgroundColor: color,
        alignItems: "center",
        justifyContent: "center",
      }}
      clickAction="OPEN_URI"
      clickActionData={{ uri }}
      accessibilityLabel={label}
    >
      <SvgWidget svg={svg} style={{ width: 20, height: 20 }} />
    </FlexWidget>
  );
}

export function QuickWidget({ label, p = widgetLight }: { label: string; p?: WidgetPalette }) {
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
        flexDirection: "column",
        justifyContent: "space-between",
      }}
      clickAction="OPEN_URI"
      clickActionData={{ uri: "calmnote://quick-add" }}
      accessibilityLabel={label}
    >
      <TextWidget
        text={`+ ${label}`}
        maxLines={1}
        truncate="END"
        style={{ fontSize: 16, fontWeight: "700", color: p.text }}
      />
      <FlexWidget style={{ flexDirection: "row", width: "match_parent", flexGap: 8 }}>
        <Shortcut
          svg={mic("#FFFFFF")}
          color={p.pink}
          uri="calmnote://quick-add?voice=1"
          label={`${label}: mic`}
        />
        <Shortcut svg={pen(p.onInk)} color={p.ink} uri="calmnote://new-note" label="Note" />
      </FlexWidget>
    </FlexWidget>
  );
}
