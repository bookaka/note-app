// The handle beside a block (like Notion): "+" adds a block below and opens the "/" menu, and the
// grip drags the block to another place or, when clicked, opens a menu: turn into, duplicate,
// delete, move up, move down.
//
// Only with a mouse or trackpad ("pointer: fine"): it appears when the pointer is over a block. On a
// phone there is no pointer to hover with, and the "/" menu and the toolbar do the same jobs.
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { SLASH_ITEMS } from "./slash-menu";

type Lang = "vi" | "en";

const TEXT: Record<string, Record<Lang, string>> = {
  add: { vi: "Thêm khối bên dưới", en: "Add a block below" },
  grip: { vi: "Kéo để di chuyển, bấm để mở menu", en: "Drag to move, click for the menu" },
  menu: { vi: "Khối", en: "Block" },
  turnInto: { vi: "Chuyển thành", en: "Turn into" },
  duplicate: { vi: "Nhân đôi", en: "Duplicate" },
  delete: { vi: "Xóa", en: "Delete" },
  up: { vi: "Chuyển lên", en: "Move up" },
  down: { vi: "Chuyển xuống", en: "Move down" },
};

/** Blocks the menu can turn a text block into (the slash menu's own items). */
const TURN_INTO = ["text", "h1", "h2", "h3", "bullets", "numbers", "todo", "quote"];
/** Blocks whose text can be turned into another kind (not a table, a picture or a rule). */
const TURNABLE = new Set([
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
]);

let lang: Lang = "vi";
export function setHandleLocale(next: Lang): void {
  lang = next;
}

interface Block {
  pos: number;
  node: PMNode;
  dom: HTMLElement;
}

const key = new PluginKey("blockHandle");

export interface BlockHandleStorage {
  /** Opens the block menu for the block the cursor is in, beside the given button (the toolbar's). */
  openForCursor: ((anchor: HTMLElement) => void) | null;
}

export const BlockHandle = Extension.create<unknown, BlockHandleStorage>({
  name: "blockHandle",
  addStorage() {
    return { openForCursor: null };
  },
  addProseMirrorPlugins() {
    const storage = this.storage;
    const editor = this.editor;
    let handle: HTMLDivElement | null = null;
    let menu: HTMLDivElement | null = null;
    let current: Block | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;

    const fine = () => window.matchMedia("(pointer: fine)").matches;

    /** The top-level block under a point; the left margin (where the handle sits) counts too. */
    const blockAt = (view: EditorView, x: number, y: number): Block | null => {
      const box = view.dom.getBoundingClientRect();
      const found = view.posAtCoords({
        left: Math.min(Math.max(x, box.left + 4), box.right - 4),
        top: y,
      });
      if (!found) return null;
      const $pos = view.state.doc.resolve(found.pos);
      let pos = $pos.depth >= 1 ? $pos.before(1) : found.inside;
      // in a list, the handle belongs to the item under the pointer (the deepest one), not the list
      for (let d = $pos.depth; d >= 1; d--) {
        const name = $pos.node(d).type.name;
        if (name === "listItem" || name === "taskItem") {
          pos = $pos.before(d);
          break;
        }
      }
      if (pos < 0) return null;
      const node = view.state.doc.nodeAt(pos);
      const dom = view.nodeDOM(pos);
      return node && dom instanceof HTMLElement ? { pos, node, dom } : null;
    };

    const closeMenu = () => {
      menu?.remove();
      menu = null;
    };
    const hide = () => {
      closeMenu();
      handle?.remove();
      handle = null;
      current = null;
    };

    const button = (label: string, aria: string): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "handle-btn";
      b.textContent = label;
      b.setAttribute("aria-label", aria);
      b.title = aria;
      b.addEventListener("mousedown", (e) => e.stopPropagation());
      return b;
    };

    /** The blocks beside this one: the page's blocks, or the items of the same list. */
    const siblings = (view: EditorView, of: Block): Block[] => {
      const out: Block[] = [];
      const $at = view.state.doc.resolve(of.pos);
      const start = $at.start();
      $at.parent.forEach((node, offset) => {
        const pos = start + offset;
        const dom = view.nodeDOM(pos);
        if (dom instanceof HTMLElement) out.push({ pos, node, dom });
      });
      return out;
    };

    const act = (view: EditorView, block: Block, what: string) => {
      const { state } = view;
      const end = block.pos + block.node.nodeSize;
      if (what === "duplicate") {
        view.dispatch(state.tr.insert(end, block.node));
      } else if (what === "delete") {
        view.dispatch(state.tr.delete(block.pos, end));
      } else if (what === "up" || what === "down") {
        const all = siblings(view, block);
        const i = all.findIndex((b) => b.pos === block.pos);
        const other = all[what === "up" ? i - 1 : i + 1];
        if (other) {
          const tr = state.tr;
          if (what === "up") {
            tr.delete(block.pos, end).insert(other.pos, block.node);
          } else {
            tr.insert(other.pos + other.node.nodeSize, block.node).delete(block.pos, end);
          }
          view.dispatch(tr);
        }
      }
      view.focus();
    };

    const openMenu = (view: EditorView, block: Block, anchor: HTMLElement) => {
      closeMenu();
      menu = document.createElement("div");
      menu.className = "bubble handle-menu";
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", TEXT.menu![lang]);
      const list = document.createElement("div");
      list.className = "bubble-list";
      const row = (icon: string, label: string, run: () => void) => {
        const r = document.createElement("button");
        r.type = "button";
        r.className = "bubble-row";
        r.setAttribute("role", "menuitem");
        r.innerHTML = '<span class="slash-icon"></span><b></b>';
        r.querySelector(".slash-icon")!.textContent = icon;
        r.querySelector("b")!.textContent = label;
        r.addEventListener("mousedown", (e) => {
          e.preventDefault();
          run();
        });
        list.append(r);
      };
      const done = () => hide();
      row("⧉", TEXT.duplicate![lang], () => (act(view, block, "duplicate"), done()));
      row("↑", TEXT.up![lang], () => (act(view, block, "up"), done()));
      row("↓", TEXT.down![lang], () => (act(view, block, "down"), done()));
      row("🗑", TEXT.delete![lang], () => (act(view, block, "delete"), done()));
      if (TURNABLE.has(block.node.type.name)) {
        const title = document.createElement("div");
        title.className = "bubble-label";
        title.textContent = TEXT.turnInto![lang];
        list.append(title);
        for (const item of SLASH_ITEMS.filter((i) => TURN_INTO.includes(i.id))) {
          row(item.icon, item.label[lang], () => {
            editor.commands.setTextSelection(block.pos + 1);
            item.run(editor);
            done();
          });
        }
      }
      menu.append(list);
      document.body.appendChild(menu);
      const a = anchor.getBoundingClientRect();
      const h = menu.offsetHeight;
      const w = menu.offsetWidth;
      if (a.top > window.innerHeight / 2) {
        // an anchor in the lower half (the toolbar): open upwards and keep inside the screen
        menu.style.left = Math.max(8, Math.min(a.left, window.innerWidth - w - 8)) + "px";
        menu.style.top = Math.max(8, a.top - h - 10) + "px";
      } else {
        menu.style.left = Math.min(a.right + 6, window.innerWidth - w - 8) + "px";
        menu.style.top = Math.max(8, Math.min(a.top, window.innerHeight - h - 8)) + "px";
      }
    };

    const show = (view: EditorView, block: Block) => {
      if (!handle) {
        handle = document.createElement("div");
        handle.className = "block-handle";
        const add = button("+", TEXT.add![lang]);
        add.style.cursor = "pointer";
        // a div, not a button: a button does not start a drag reliably
        const grip = document.createElement("div");
        grip.className = "handle-btn";
        grip.textContent = "⋮⋮";
        grip.setAttribute("role", "button");
        grip.setAttribute("aria-label", TEXT.grip![lang]);
        grip.title = TEXT.grip![lang];
        grip.tabIndex = 0;
        grip.draggable = true;
        grip.addEventListener("mousedown", (e) => e.stopPropagation());
        grip.addEventListener("keydown", (e) => {
          if ((e.key === "Enter" || e.key === " ") && current) {
            e.preventDefault();
            if (menu) closeMenu();
            else openMenu(view, current, grip);
          }
        });
        add.addEventListener("click", () => {
          if (!current) return;
          const at = current.pos + current.node.nodeSize;
          const kind = current.node.type.name;
          if (kind === "listItem" || kind === "taskItem") {
            // an item of a list: "+" adds the next item of that list
            editor
              .chain()
              .insertContentAt(at, { type: kind, content: [{ type: "paragraph" }] })
              .focus(at + 2)
              .run();
            hide();
            return;
          }
          editor
            .chain()
            .insertContentAt(at, { type: "paragraph" })
            .focus(at + 1)
            .insertContent("/")
            .run();
          hide();
        });
        grip.addEventListener("click", () => {
          if (!current) return;
          if (menu) closeMenu();
          else openMenu(view, current, grip);
        });
        grip.addEventListener("dragstart", (event) => {
          if (!current || !event.dataTransfer) return;
          closeMenu();
          const selection = NodeSelection.create(view.state.doc, current.pos);
          view.dispatch(view.state.tr.setSelection(selection));
          view.dragging = { slice: selection.content(), move: true };
          event.dataTransfer.effectAllowed = "copyMove";
          event.dataTransfer.setData("text/plain", "");
          event.dataTransfer.setDragImage(current.dom, 0, 0);
        });
        handle.append(add, grip);
        handle.addEventListener("mouseenter", () => clearTimeout(hideTimer));
        document.body.appendChild(handle);
      }
      current = block;
      const rect = block.dom.getBoundingClientRect();
      handle.style.top = rect.top + 2 + "px";
      // always in the left margin of the page, however deep the item is nested
      handle.style.left = Math.max(2, view.dom.getBoundingClientRect().left - 54) + "px";
    };

    return [
      new Plugin({
        key,
        view: (view) => {
          const move = (event: MouseEvent) => {
            if (!fine() || !view.editable) return;
            const target = event.target as Node | null;
            if (target && (handle?.contains(target) || menu?.contains(target))) {
              clearTimeout(hideTimer);
              return;
            }
            const box = view.dom.getBoundingClientRect();
            const inside =
              event.clientX >= box.left - 70 &&
              event.clientX <= box.right &&
              event.clientY >= box.top &&
              event.clientY <= box.bottom;
            if (!inside) {
              clearTimeout(hideTimer);
              hideTimer = setTimeout(() => !menu && hide(), 300);
              return;
            }
            clearTimeout(hideTimer);
            const block = blockAt(view, event.clientX, event.clientY);
            if (block && (!current || current.pos !== block.pos)) show(view, block);
          };
          const outside = (event: MouseEvent) => {
            const target = event.target as Node | null;
            if (menu && target && !menu.contains(target) && !handle?.contains(target)) closeMenu();
          };
          document.addEventListener("mousemove", move);
          document.addEventListener("mousedown", outside, true);
          storage.openForCursor = (anchor) => {
            const $from = view.state.selection.$from;
            if ($from.depth < 1) return;
            let pos = $from.before(1);
            for (let d = $from.depth; d >= 1; d--) {
              const name = $from.node(d).type.name;
              if (name === "listItem" || name === "taskItem") {
                pos = $from.before(d);
                break;
              }
            }
            const node = view.state.doc.nodeAt(pos);
            const dom = view.nodeDOM(pos);
            if (!node || !(dom instanceof HTMLElement)) return;
            if (menu) closeMenu();
            else openMenu(view, { pos, node, dom }, anchor);
          };
          return {
            // typing moves blocks around: forget the one the handle was on
            update: () => {
              if (current && !view.state.doc.nodeAt(current.pos)) hide();
            },
            destroy: () => {
              storage.openForCursor = null;
              document.removeEventListener("mousemove", move);
              document.removeEventListener("mousedown", outside, true);
              hide();
            },
          };
        },
        props: {
          handleKeyDown(_view, event) {
            if (event.key === "Escape" && menu) {
              closeMenu();
              return true;
            }
            return false;
          },
        },
      }),
    ];
  },
});
