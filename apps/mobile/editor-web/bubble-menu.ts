// The bar that floats over selected text (like Notion): turn the block into something else, bold,
// italic, underline, strike, code and a link, without going to the toolbar at the bottom.
//
// Only with a mouse or trackpad ("pointer: fine"). On a phone the system already shows its own
// bar over a selection and the keyboard is open, so this one would sit on top of it.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { SLASH_ITEMS } from "./slash-menu";

type Lang = "vi" | "en";

const TEXT: Record<string, Record<Lang, string>> = {
  turnInto: { vi: "Chuyển thành", en: "Turn into" },
  bold: { vi: "Đậm", en: "Bold" },
  italic: { vi: "Nghiêng", en: "Italic" },
  underline: { vi: "Gạch chân", en: "Underline" },
  strike: { vi: "Gạch ngang", en: "Strikethrough" },
  code: { vi: "Mã", en: "Code" },
  link: { vi: "Liên kết", en: "Link" },
  url: { vi: "Dán hoặc gõ địa chỉ rồi nhấn Enter", en: "Paste or type an address, then Enter" },
};

/** Blocks the "turn into" list offers (the slash menu's own items, so both do the same thing). */
const TURN_INTO = ["text", "h1", "h2", "h3", "bullets", "numbers", "todo", "quote", "code"];

let lang: Lang = "vi";
export function setBubbleLocale(next: Lang): void {
  lang = next;
}

/** "example.com" is a web address too: add the scheme a link needs. */
export function toHref(input: string): string {
  const value = input.trim();
  if (value === "") return "";
  return /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
}

const MARKS = [
  { id: "bold", label: "B", style: "font-weight:800" },
  { id: "italic", label: "I", style: "font-style:italic" },
  { id: "underline", label: "U", style: "text-decoration:underline" },
  { id: "strike", label: "S", style: "text-decoration:line-through" },
  { id: "code", label: "</>", style: "font-family:ui-monospace,monospace;font-size:12px" },
] as const;

const key = new PluginKey("bubbleMenu");

export const BubbleMenu = Extension.create({
  name: "bubbleMenu",
  addProseMirrorPlugins() {
    const editor = this.editor;
    let bar: HTMLDivElement | null = null;
    let mode: "marks" | "turn" | "link" = "marks";
    let shownFor = "";

    const fine = () => window.matchMedia("(pointer: fine)").matches;
    const close = () => {
      bar?.remove();
      bar = null;
      mode = "marks";
      shownFor = "";
    };
    const toggle = (id: string) => {
      const chain = editor.chain().focus();
      if (id === "bold") chain.toggleBold().run();
      else if (id === "italic") chain.toggleItalic().run();
      else if (id === "underline") chain.toggleUnderline().run();
      else if (id === "strike") chain.toggleStrike().run();
      else chain.toggleCode().run();
    };
    const button = (label: string, aria: string, on: boolean, style = "") => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "bubble-btn" + (on ? " on" : "");
      b.setAttribute("aria-label", aria);
      b.setAttribute("aria-pressed", String(on));
      b.title = aria;
      b.innerHTML = `<span style="${style}"></span>`;
      b.firstElementChild!.textContent = label;
      // mousedown (not click) with preventDefault keeps the selection
      b.addEventListener("mousedown", (e) => e.preventDefault());
      return b;
    };

    const fill = (view: EditorView) => {
      if (!bar) return;
      bar.replaceChildren();
      if (mode === "link") {
        const input = document.createElement("input");
        input.className = "bubble-input";
        input.type = "url";
        input.placeholder = TEXT.url![lang];
        input.setAttribute("aria-label", TEXT.link![lang]);
        input.value = (editor.getAttributes("link").href as string | undefined) ?? "";
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            const href = toHref(input.value);
            if (href === "") editor.chain().focus().extendMarkRange("link").unsetLink().run();
            else editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
            mode = "marks";
            fill(view);
          } else if (e.key === "Escape") {
            e.preventDefault();
            mode = "marks";
            editor.commands.focus();
            fill(view);
          }
        });
        bar.append(input);
        setTimeout(() => input.focus(), 0);
        return;
      }
      if (mode === "turn") {
        const list = document.createElement("div");
        list.className = "bubble-list";
        for (const item of SLASH_ITEMS.filter((i) => TURN_INTO.includes(i.id))) {
          const row = document.createElement("button");
          row.type = "button";
          row.className = "bubble-row";
          row.innerHTML = '<span class="slash-icon"></span><b></b>';
          row.querySelector(".slash-icon")!.textContent = item.icon;
          row.querySelector("b")!.textContent = item.label[lang];
          row.addEventListener("mousedown", (e) => {
            e.preventDefault();
            item.run(editor);
            mode = "marks";
            fill(view);
          });
          list.append(row);
        }
        bar.append(list);
        return;
      }
      const turn = button("Aa ▾", TEXT.turnInto![lang], false, "font-weight:700");
      turn.classList.add("wide");
      turn.addEventListener("click", () => {
        mode = "turn";
        fill(view);
        place(view);
      });
      bar.append(turn);
      for (const m of MARKS) {
        const b = button(m.label, TEXT[m.id]![lang], editor.isActive(m.id), m.style);
        b.addEventListener("click", () => {
          toggle(m.id);
          fill(view);
        });
        bar.append(b);
      }
      const link = button("🔗", TEXT.link![lang], editor.isActive("link"));
      link.addEventListener("click", () => {
        mode = "link";
        fill(view);
      });
      bar.append(link);
    };

    const place = (view: EditorView) => {
      if (!bar) return;
      const { from, to } = view.state.selection;
      const start = view.coordsAtPos(from);
      const end = view.coordsAtPos(to);
      const width = bar.offsetWidth;
      const height = bar.offsetHeight;
      const centre = start.top === end.top ? (start.left + end.right) / 2 : start.left + width / 2;
      const left = Math.min(Math.max(8, centre - width / 2), window.innerWidth - width - 8);
      const above = Math.min(start.top, end.top) - height - 8;
      bar.style.left = left + "px";
      bar.style.top = (above >= 8 ? above : Math.max(end.bottom, start.bottom) + 8) + "px";
    };

    return [
      new Plugin({
        key,
        view: () => ({
          update(view) {
            const { selection } = view.state;
            const inCode = selection.$from.parent.type.name === "codeBlock";
            if (
              !(selection instanceof TextSelection) ||
              selection.empty ||
              inCode ||
              !fine() ||
              (!view.hasFocus() && mode !== "link")
            ) {
              if (!(mode === "link" && bar?.contains(document.activeElement))) close();
              return;
            }
            // a new selection starts at the marks again; the same one keeps its open list or link box
            const id = `${selection.from}:${selection.to}`;
            if (!bar) {
              bar = document.createElement("div");
              bar.className = "bubble";
              bar.setAttribute("role", "toolbar");
              bar.setAttribute("aria-label", TEXT.turnInto![lang]);
              document.body.appendChild(bar);
              mode = "marks";
              fill(view);
            } else if (id !== shownFor && mode !== "link") {
              mode = "marks";
              fill(view);
            } else if (mode === "marks") {
              fill(view);
            }
            shownFor = id;
            place(view);
          },
          destroy: close,
        }),
        props: {
          handleKeyDown(_view, event) {
            if (event.key === "Escape" && bar) {
              close();
              return true;
            }
            return false;
          },
        },
      }),
    ];
  },
});
