// P14, inside the web view. At the end of every checklist item a small clock shows; tapping it asks
// the app to schedule the item (the app opens its sheet). An item that has a task shows its time
// instead, in a chip. The item is named by the stable Yjs id of its element ("client:clock"), the
// same on every device; the page finds it through the Yjs binding's mapping. Nothing here changes
// the document.
import { Extension } from "@tiptap/core";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { type Node as PMNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type * as Y from "yjs";
import type { TaskBadge } from "@note/shared";

interface PluginState {
  badges: Map<string, TaskBadge>;
  set: DecorationSet;
}

const key = new PluginKey<PluginState>("taskSchedule");

const CLOCK =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="13" r="8"></circle><path d="M12 9v4l2.5 2"></path></svg>';

const BELL =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"></path></svg>';

interface Binding {
  mapping: Map<Y.AbstractType<unknown>, unknown>;
}

/** The Yjs id key of every checklist item node the binding knows. */
function itemKeys(state: EditorState): Map<PMNode, string> {
  const out = new Map<PMNode, string>();
  const b = (ySyncPluginKey.getState(state) as { binding?: Binding } | undefined)?.binding;
  if (!b) return out;
  for (const [type, node] of b.mapping) {
    const item = (type as unknown as { _item: { id: { client: number; clock: number } } | null })
      ._item;
    if (!item || Array.isArray(node)) continue;
    const n = node as PMNode;
    if (n.type?.name === "taskItem") out.set(n, `${item.id.client}:${item.id.clock}`);
  }
  return out;
}

/** Where a checklist item is in the document, or null when the page does not have it (yet). */
export function itemPosition(state: EditorState, itemKey: string): number | null {
  const keys = itemKeys(state);
  let found: number | null = null;
  state.doc.descendants((node, pos) => {
    if (found === null && keys.get(node) === itemKey) found = pos;
    return found === null;
  });
  return found;
}

function button(
  itemKey: string,
  text: string,
  badge: TaskBadge | undefined,
  onSchedule: (k: string, t: string) => void,
): HTMLElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = badge ? `task-line ${badge.tone}` : "task-chip idle";
  el.setAttribute("contenteditable", "false");
  el.setAttribute("aria-label", badge ? badge.label : "Schedule");
  el.innerHTML = badge ? "" : CLOCK;
  if (badge) {
    const label = document.createElement("span");
    label.textContent = badge.label;
    el.appendChild(label);
    if (badge.remind) {
      const bell = document.createElement("span");
      bell.className = "remind";
      bell.innerHTML = `${BELL}<span></span>`;
      (bell.lastElementChild as HTMLElement).textContent = badge.remind;
      el.appendChild(bell);
    }
  }
  // The page keeps its focus and keyboard: the press is handled on release.
  el.addEventListener("mousedown", (e) => e.preventDefault());
  el.addEventListener("click", (e) => {
    e.preventDefault();
    onSchedule(itemKey, text);
  });
  return el;
}

function build(
  state: EditorState,
  badges: Map<string, TaskBadge>,
  onSchedule: (k: string, t: string) => void,
): DecorationSet {
  const keys = itemKeys(state);
  if (keys.size === 0) return DecorationSet.empty;
  const decos: Decoration[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name !== "taskItem") return true;
    const itemKey = keys.get(node);
    const first = node.firstChild;
    if (itemKey && first && first.type.name === "paragraph") {
      const badge = badges.get(itemKey);
      const text = first.textContent.slice(0, 300);
      decos.push(
        Decoration.widget(
          badge ? pos + 1 + first.nodeSize : pos + first.nodeSize,
          () => button(itemKey, text, badge, onSchedule),
          {
            side: 1,
            key: `ts-${itemKey}-${badge?.tone ?? ""}-${badge?.label ?? ""}-${badge?.remind ?? ""}`,
            ignoreSelection: true,
            stopEvent: () => true,
          },
        ),
      );
    }
    return true;
  });
  return DecorationSet.create(state.doc, decos);
}

export interface TaskScheduleOptions {
  onSchedule: (itemKey: string, text: string) => void;
}

export const TaskSchedule = Extension.create<TaskScheduleOptions>({
  name: "taskSchedule",
  addOptions() {
    return { onSchedule: () => undefined };
  },
  addProseMirrorPlugins() {
    const onSchedule = this.options.onSchedule;
    return [
      new Plugin<PluginState>({
        key,
        state: {
          init: () => ({ badges: new Map(), set: DecorationSet.empty }),
          apply: (tr, old, _oldState, newState) => {
            const meta = tr.getMeta(key) as Map<string, TaskBadge> | undefined;
            const badges = meta ?? old.badges;
            return { badges, set: build(newState, badges, onSchedule) };
          },
        },
        props: { decorations: (state) => key.getState(state)?.set },
      }),
    ];
  },
});

/** Replaces the badges (the app sent a new list); the decorations are rebuilt. */
export function setTaskBadges(
  view: { state: EditorState; dispatch: (tr: EditorState["tr"]) => void },
  badges: TaskBadge[],
): void {
  view.dispatch(view.state.tr.setMeta(key, new Map(badges.map((b) => [b.key, b]))));
}
