import { describe, expect, it } from "vitest";
import { auditNodes, center, findNode, matches, parseNodes, sticksOut } from "./android-ui.mjs";

const XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" content-desc="" checkable="false" checked="false" clickable="false" bounds="[0,0][1080,2400]">
<node index="0" text="Buy milk &amp; eggs" class="android.widget.TextView" content-desc="" checkable="false" checked="false" clickable="false" bounds="[180,800][700,860]" />
<node index="1" text="" class="android.view.View" content-desc="Buy milk &amp; eggs" checkable="true" checked="true" clickable="true" bounds="[90,790][150,850]" />
<node index="2" text="gone" class="android.view.View" content-desc="" checkable="false" checked="false" clickable="false" bounds="[0,0][0,0]" />
<node index="3" text="Add a task" class="android.widget.TextView" content-desc="" checkable="false" checked="false" clickable="false" bounds="[160,2040][400,2100]" />
</node></hierarchy>`;

describe("the Android screen reader", () => {
  const nodes = parseNodes(XML);

  it("reads text, labels, state and bounds, and skips what has no size", () => {
    expect(nodes.map((n: { text: string; desc: string }) => n.text || n.desc)).toEqual([
      "",
      "Buy milk & eggs",
      "Buy milk & eggs",
      "Add a task",
    ]);
    const box = nodes.find((n: { checkable: boolean }) => n.checkable);
    expect(box).toMatchObject({ checked: true, clickable: true, x1: 90, y2: 850 });
  });

  it("finds by text or label, by state, and prefers the smallest match", () => {
    expect(findNode(nodes, "Add a task")).toBeDefined();
    expect(findNode(nodes, { desc: "Buy milk & eggs", checked: true })?.checkable).toBe(true);
    expect(findNode(nodes, { desc: "Buy milk & eggs", checked: false })).toBeUndefined();
    // the label of the small box and the text of the wide row: the box (smaller) wins
    expect(findNode(nodes, "Buy milk & eggs")?.checkable).toBe(true);
    expect(findNode(nodes, { contains: "milk" })).toBeDefined();
    expect(findNode(nodes, { starts: "Add" })).toBeDefined();
    expect(findNode(nodes, "nothing")).toBeUndefined();
    expect(matches(nodes[3]!, { text: "Add a task" })).toBe(true);
  });

  it("reads which control has the focus", () => {
    const xml = `<hierarchy><node text="" content-desc="New note" class="android.view.View" clickable="true" checkable="false" checked="false" focused="true" bounds="[10,10][110,110]" /><node text="x" content-desc="" class="android.view.View" clickable="false" checkable="false" checked="false" focused="false" bounds="[0,200][50,250]" /></hierarchy>`;
    expect(parseNodes(xml).map((n: { focused: boolean }) => n.focused)).toEqual([true, false]);
  });

  it("taps in the middle of a control", () => {
    expect(center(findNode(nodes, "Add a task")!)).toEqual({ x: 280, y: 2070 });
  });

  it("finds controls with nothing to announce, and small ones", () => {
    const xml = `<hierarchy>
<node text="" content-desc="" class="android.view.View" clickable="true" checkable="false" checked="false" bounds="[0,0][200,200]" />
<node text="" content-desc="" class="android.view.View" clickable="true" checkable="false" checked="false" bounds="[300,0][500,200]"><node text="Named by its content" content-desc="" class="android.widget.TextView" clickable="false" checkable="false" checked="false" bounds="[310,10][490,60]" /></node>
<node text="" content-desc="Tiny" class="android.view.View" clickable="true" checkable="false" checked="false" bounds="[600,0][630,30]" />
</hierarchy>`;
    const a = auditNodes(parseNodes(xml), 160);
    expect(a.unnamed).toEqual(["View [0,0][200,200]"]);
    expect(a.small).toEqual(["Tiny"]);
  });
  it("finds what sticks out of the screen sideways", () => {
    const nodes = parseNodes(XML);
    expect(sticksOut(nodes, 1080)).toEqual([]);
    // the same screen on a narrower display: the text ending at 700 still fits, a wider one does not
    expect(sticksOut(nodes, 600).map((n) => n.text)).toContain("Buy milk & eggs");
  });
});
