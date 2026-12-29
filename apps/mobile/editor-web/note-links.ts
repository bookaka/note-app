// [[Title]] in the text is a link to the note with that title (see store/links.ts). Like a page link
// in Notion it shows as the title alone, with a page icon; a click (or a tap) opens the note. The
// text stays exactly what was written: the brackets are only hidden, and they come back while the
// cursor is inside the link, so the title can still be edited with the keyboard.
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

const LINK = /\[\[([^[\]\n]{1,200})\]\]/g;

/** Lower case without diacritics, whitespace collapsed: the same match as the app's store. */
export function foldTitle(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

let known: Set<string> | null = null; // null until the app sent the titles: every link looks found

/** The titles of the person's notes, so a link to a note that does not exist looks different. */
export function setLinkTargets(titles: string[]): void {
  known = new Set(titles.map(foldTitle).filter((t) => t !== ""));
}

/** Where the links are in a document: [from, to) of the whole link and its title. */
export function findNoteLinks(doc: PMNode): { from: number; to: number; title: string }[] {
  const out: { from: number; to: number; title: string }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.spec.code) return false; // a code block: "[[ -f x ]]" in a shell line is no link
    if (!node.isText || !node.text || node.marks.some((m) => m.type.spec.code)) return;
    for (const m of node.text.matchAll(LINK)) {
      const title = (m[1] ?? "").trim();
      if (title === "") continue;
      const from = pos + (m.index ?? 0);
      out.push({ from, to: from + m[0].length, title });
    }
  });
  return out;
}

function pageIcon(): HTMLElement {
  const el = document.createElement("span");
  el.className = "note-link-icon";
  el.setAttribute("aria-hidden", "true");
  el.innerHTML =
    '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
  return el;
}

function decorate(state: EditorState): DecorationSet {
  const { from: selFrom, to: selTo } = state.selection;
  const decos: Decoration[] = [];
  for (const l of findNoteLinks(state.doc)) {
    // the cursor in (or touching) the link: show it as written, to edit
    const editing = selFrom <= l.to && selTo >= l.from;
    const missing = known !== null && !known.has(foldTitle(l.title));
    const cls = "note-link" + (editing ? " editing" : "") + (missing ? " missing" : "");
    decos.push(
      Decoration.inline(l.from, l.to, { class: cls, "data-title": l.title }),
      Decoration.inline(l.from, l.from + 2, { class: "note-link-mark" }),
      Decoration.inline(l.to - 2, l.to, { class: "note-link-mark" }),
    );
    if (!editing) decos.push(Decoration.widget(l.from, pageIcon, { side: 1, key: "icon" }));
  }
  return DecorationSet.create(state.doc, decos);
}

const key = new PluginKey<DecorationSet>("noteLinks");

/** Draws the links again (after the titles of the notes changed). */
export function refreshNoteLinks(view: EditorView): void {
  view.dispatch(view.state.tr.setMeta(key, true));
}

export const NoteLinks = Extension.create<{ onOpen: (title: string) => void }>({
  name: "noteLinks",
  addOptions() {
    return { onOpen: () => undefined };
  },
  addProseMirrorPlugins() {
    const open = this.options.onOpen;
    // The press decides: pressing puts the cursor in the link (and shows its brackets) before the
    // click arrives, so whether it was a link to open is read when the press starts.
    let pressed: string | null = null;
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_config, state) => decorate(state),
          apply: (tr, old, _before, state) =>
            tr.docChanged || tr.selectionSet || tr.getMeta(key) ? decorate(state) : old,
        },
        props: {
          decorations: (state) => key.getState(state),
          handleDOMEvents: {
            mousedown(_view, event) {
              const target = event.target as HTMLElement | null;
              const el = target?.closest?.(".note-link, .note-link-icon");
              const link = el?.classList.contains("note-link-icon")
                ? (el.nextElementSibling?.closest(".note-link") ?? null)
                : el;
              pressed =
                link && !link.classList.contains("editing") && event.button === 0
                  ? link.getAttribute("data-title")
                  : null;
              return false;
            },
          },
          handleClick(view) {
            const title = pressed;
            pressed = null;
            // a press that ended as a selection is not a click on the link
            if (!title || !view.state.selection.empty) return false;
            open(title);
            return true;
          },
        },
      }),
    ];
  },
});
