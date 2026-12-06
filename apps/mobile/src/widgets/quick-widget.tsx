/** The quick-add widget (2 x 2): a big + that opens quick add, and a button for a new note. */
import { FlexWidget, TextWidget } from "react-native-android-widget";

export const QUICK_WIDGET_NAME = "QuickAdd";

export function QuickWidget({ label }: { label: string }) {
  return (
    <FlexWidget
      style={{
        height: "match_parent",
        width: "match_parent",
        backgroundColor: "#121016",
        borderRadius: 24,
        padding: 14,
        flexDirection: "column",
        justifyContent: "space-between",
      }}
      clickAction="OPEN_URI"
      clickActionData={{ uri: "calmnote://quick-add" }}
    >
      <TextWidget text={label} style={{ fontSize: 15, fontWeight: "700", color: "#ffffff" }} />
      <FlexWidget style={{ flexDirection: "row" }}>
        <FlexWidget
          style={{
            width: 48,
            height: 40,
            borderRadius: 14,
            backgroundColor: "#ff5c93",
            alignItems: "center",
            justifyContent: "center",
          }}
          clickAction="OPEN_URI"
          clickActionData={{ uri: "calmnote://quick-add" }}
        >
          <TextWidget text="+" style={{ fontSize: 22, fontWeight: "700", color: "#121016" }} />
        </FlexWidget>
        <FlexWidget
          style={{
            width: 48,
            height: 40,
            borderRadius: 14,
            backgroundColor: "#2e2a37",
            alignItems: "center",
            justifyContent: "center",
            marginLeft: 8,
          }}
          clickAction="OPEN_URI"
          clickActionData={{ uri: "calmnote://new-note" }}
        >
          <TextWidget text="✎" style={{ fontSize: 18, color: "#ffffff" }} />
        </FlexWidget>
      </FlexWidget>
    </FlexWidget>
  );
}
