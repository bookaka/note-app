// P11 live cursors, inside the web view. The local selection is turned into two Yjs relative
// positions (they survive concurrent edits) and posted to the app; the other people's cursors come
// back the same way and are drawn as decorations: a caret with the person's name and a tinted
// selection. Nothing here touches the document.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";
import type { RemoteCursor } from "@note/shared";

const key = new PluginKey<DecorationSet>("remoteCursors");

interface Binding {
  type: Y.XmlFragment;
  mapping: Map<unknown, unknown>;
  doc: Y.Doc;
}

function binding(state: EditorState): Binding | null {
  const s = ySyncPluginKey.getState(state) as
    { binding?: Binding; type?: Y.XmlFragment } | undefined;
  return s?.binding ?? null;
}

/** The selection as JSON of two relative positions, or null when it cannot be expressed. */
export function localCursor(state: EditorState): string | null {
  const b = binding(state);
  if (!b) return null;
  const { anchor, head } = state.selection;
  const a = absolutePositionToRelativePosition(anchor, b.type, b.mapping as never);
  const h = absolutePositionToRelativePosition(head, b.type, b.mapping as never);
  return JSON.stringify({ a: Y.relativePositionToJSON(a), h: Y.relativePositionToJSON(h) });
}

function toAbsolute(state: EditorState, b: Binding, json: unknown): number | null {
  try {
    const rel = Y.createRelativePositionFromJSON(json);
    const pos = relativePositionToAbsolutePosition(b.doc, b.type, rel, b.mapping as never);
    return pos === null ? null : Math.max(0, Math.min(pos, state.doc.content.size));
  } catch {
    return null;
  }
}

function caret(name: string, color: string): HTMLElement {
  const el = document.createElement("span");
  el.className = "remote-caret";
  el.style.borderColor = color;
  const label = document.createElement("span");
  label.className = "remote-caret-label";
  label.style.backgroundColor = color;
  label.textContent = name;
  el.appendChild(label);
  return el;
}

function decorations(state: EditorState, cursors: RemoteCursor[]): DecorationSet {
  const b = binding(state);
  if (!b || cursors.length === 0) return DecorationSet.empty;
  const decos: Decoration[] = [];
  for (const c of cursors) {
    let parsed: { a?: unknown; h?: unknown };
    try {
      parsed = JSON.parse(c.cursor) as { a?: unknown; h?: unknown };
    } catch {
      continue;
    }
    const anchor = toAbsolute(state, b, parsed.a);
    const head = toAbsolute(state, b, parsed.h);
    if (anchor === null || head === null) continue;
    const name = c.name.split("@")[0] || c.name;
    decos.push(
      Decoration.widget(head, () => caret(name, c.color), {
        key: `caret-${c.id}-${c.color}-${name}`,
        side: 10,
      }),
    );
    const from = Math.min(anchor, head);
    const to = Math.max(anchor, head);
    if (from < to) {
      decos.push(Decoration.inline(from, to, { style: `background-color: ${c.color}33` }));
    }
  }
  return DecorationSet.create(state.doc, decos);
}

let current: RemoteCursor[] = [];

/** Draws the other people's cursors; setRemoteCursors updates them. */
export const RemoteCursors = Extension.create({
  name: "remoteCursors",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          // Recomputed on every change: relative positions follow the text as it moves.
          apply: (_tr, _old, _oldState, newState) => decorations(newState, current),
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ];
  },
});

export function setRemoteCursors(
  view: { state: EditorState; dispatch: (tr: EditorState["tr"]) => void },
  cursors: RemoteCursor[],
): void {
  current = cursors;
  view.dispatch(view.state.tr.setMeta(key, true));
}

export const CURSOR_CSS = `
.remote-caret{position:relative;border-left:2px solid;margin-left:-1px;margin-right:-1px;pointer-events:none}
.remote-caret-label{position:absolute;top:-1.3em;left:-2px;font-size:11px;line-height:1.2;color:#fff;
padding:0 4px;border-radius:3px 3px 3px 0;white-space:nowrap;user-select:none;font-family:sans-serif}
`;
