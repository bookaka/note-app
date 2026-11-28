// The "/" menu (P14+): type "/" at the start of a line or after a space, keep typing to narrow the
// list ("/tieu", "/todo"), and pick a block with the arrows and Enter or by tapping. The typed
// "/…" is removed and the block is made. Like Notion, so a note is built from the keyboard.
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

type Lang = "vi" | "en";

type Group = "basic" | "lists" | "insert";

interface Item {
  id: string;
  group: Group;
  label: Record<Lang, string>;
  hint: Record<Lang, string>;
  keys: string; // extra words that find it (lower case, without accents)
  icon: string;
  run: (editor: Editor) => void;
}

const BASE: Omit<Item, "group">[] = [
  {
    id: "text",
    label: { vi: "Văn bản", en: "Text" },
    hint: { vi: "Đoạn văn thường", en: "Plain paragraph" },
    keys: "text paragraph van ban doan",
    icon: "T",
    run: (e) => e.chain().focus().setParagraph().run(),
  },
  {
    id: "h1",
    label: { vi: "Tiêu đề 1", en: "Heading 1" },
    hint: { vi: "Tiêu đề lớn", en: "Big section heading" },
    keys: "h1 heading title tieu de",
    icon: "H1",
    run: (e) => e.chain().focus().setHeading({ level: 1 }).run(),
  },
  {
    id: "h2",
    label: { vi: "Tiêu đề 2", en: "Heading 2" },
    hint: { vi: "Tiêu đề vừa", en: "Medium section heading" },
    keys: "h2 heading tieu de",
    icon: "H2",
    run: (e) => e.chain().focus().setHeading({ level: 2 }).run(),
  },
  {
    id: "h3",
    label: { vi: "Tiêu đề 3", en: "Heading 3" },
    hint: { vi: "Tiêu đề nhỏ", en: "Small section heading" },
    keys: "h3 heading tieu de",
    icon: "H3",
    run: (e) => e.chain().focus().setHeading({ level: 3 }).run(),
  },
  {
    id: "bullets",
    label: { vi: "Danh sách chấm", en: "Bulleted list" },
    hint: { vi: "Danh sách đơn giản", en: "A simple list" },
    keys: "bullet list ul danh sach cham",
    icon: "•",
    run: (e) => e.chain().focus().toggleBulletList().run(),
  },
  {
    id: "numbers",
    label: { vi: "Danh sách số", en: "Numbered list" },
    hint: { vi: "Danh sách có thứ tự", en: "A list with numbers" },
    keys: "number ordered list ol danh sach so",
    icon: "1.",
    run: (e) => e.chain().focus().toggleOrderedList().run(),
  },
  {
    id: "todo",
    label: { vi: "Việc cần làm", en: "To-do list" },
    hint: { vi: "Checklist, đặt giờ được", en: "A checklist you can schedule" },
    keys: "todo task check checklist viec can lam",
    icon: "☑",
    run: (e) => e.chain().focus().toggleTaskList().run(),
  },
  {
    id: "quote",
    label: { vi: "Trích dẫn", en: "Quote" },
    hint: { vi: "Đoạn trích", en: "Set a passage apart" },
    keys: "quote blockquote trich dan",
    icon: "❝",
    run: (e) => e.chain().focus().toggleBlockquote().run(),
  },
  {
    id: "code",
    label: { vi: "Khối mã", en: "Code" },
    hint: { vi: "Mã nguồn, giữ nguyên chữ", en: "Source code, kept as typed" },
    keys: "code block ma khoi",
    icon: "</>",
    run: (e) => e.chain().focus().toggleCodeBlock().run(),
  },
  {
    id: "table",
    label: { vi: "Bảng", en: "Table" },
    hint: { vi: "Hàng và cột", en: "Rows and columns" },
    keys: "table grid bang hang cot",
    icon: "▦",
    run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: "callout",
    label: { vi: "Ghi chú nổi bật", en: "Callout" },
    hint: { vi: "Ô lưu ý có biểu tượng", en: "A highlighted note with an icon" },
    keys: "callout note tip warning alert luu y canh bao ghi chu noi bat",
    icon: "💡",
    run: (e) => e.chain().focus().toggleCallout("note").run(),
  },
  {
    id: "toggle",
    label: { vi: "Mục thu gọn", en: "Toggle" },
    hint: { vi: "Tiêu đề bấm để mở hoặc đóng", en: "A title that opens and closes" },
    keys: "toggle details collapse fold thu gon mo dong",
    icon: "▸",
    run: (e) => {
      e.chain().focus().setDetails().run();
      // a new toggle starts open, so Enter after its title goes into its content
      requestAnimationFrame(() => {
        const at = e.view.domAtPos(e.state.selection.from).node;
        const el = at instanceof Element ? at : at.parentElement;
        const toggle = el?.closest<HTMLElement>('[data-type="details"]');
        if (toggle && !toggle.classList.contains("is-open"))
          toggle.querySelector("button")?.click();
      });
    },
  },
  {
    id: "divider",
    label: { vi: "Đường kẻ", en: "Divider" },
    hint: { vi: "Ngăn các phần", en: "Split sections" },
    keys: "divider line hr rule duong ke",
    icon: "—",
    run: (e) => e.chain().focus().setHorizontalRule().run(),
  },
];

const GROUPS: { id: Group; label: Record<Lang, string> }[] = [
  { id: "basic", label: { vi: "Cơ bản", en: "Basic" } },
  { id: "lists", label: { vi: "Danh sách", en: "Lists" } },
  { id: "insert", label: { vi: "Chèn", en: "Insert" } },
];
const GROUP_OF: Record<string, Group> = {
  text: "basic",
  h1: "basic",
  h2: "basic",
  h3: "basic",
  quote: "basic",
  divider: "basic",
  bullets: "lists",
  numbers: "lists",
  todo: "lists",
  toggle: "lists",
  table: "insert",
  code: "insert",
  callout: "insert",
  date: "insert",
  notelink: "insert",
  image: "insert",
};

/** What the "Date" item writes: today, long form, in the language of the menu. */
export function todayText(now: Date, l: Lang): string {
  return now.toLocaleDateString(l === "vi" ? "vi-VN" : "en-US", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

const MORE: Omit<Item, "group">[] = [
  {
    id: "date",
    label: { vi: "Ngày hôm nay", en: "Today's date" },
    hint: { vi: "Viết ngày hôm nay vào ghi chú", en: "Write today's date" },
    keys: "date today time ngay hom nay",
    icon: "📅",
    run: (e) =>
      e
        .chain()
        .focus()
        .insertContent(todayText(new Date(), lang) + " ")
        .run(),
  },
  {
    id: "notelink",
    label: { vi: "Liên kết tới ghi chú", en: "Link to a note" },
    hint: { vi: "Chọn một ghi chú khác để liên kết", en: "Pick another note to link to" },
    keys: "link note page mention backlink lien ket ghi chu [[",
    icon: "↗",
    // typing the brackets opens the note picker (note-link-menu.ts)
    run: (e) => e.chain().focus().insertContent("[[").run(),
  },
  {
    id: "image",
    label: { vi: "Ảnh", en: "Image" },
    hint: { vi: "Chèn ảnh từ máy", en: "Add a picture from this device" },
    keys: "image picture photo img anh hinh",
    icon: "🖼",
    run: () => {
      window.dispatchEvent(new CustomEvent("editor:pick-image"));
    },
  },
  {
    id: "camera",
    label: { vi: "Chụp ảnh", en: "Take a photo" },
    hint: { vi: "Chụp bằng camera rồi chèn vào", en: "Use the camera and add the picture" },
    keys: "camera photo take picture shoot chup anh may",
    icon: "📷",
    run: () => {
      window.dispatchEvent(new CustomEvent("editor:pick-image", { detail: { camera: true } }));
    },
  },
];

/** Every item, grouped (Basic, Lists, Insert) in that order. */
export const SLASH_ITEMS: Item[] = [...BASE, ...MORE]
  .map((i) => ({ ...i, group: GROUP_OF[i.id] ?? "insert" }))
  .sort(
    (a, b) => GROUPS.findIndex((g) => g.id === a.group) - GROUPS.findIndex((g) => g.id === b.group),
  );

/** Lower case without accents, so "tieu" finds "Tiêu đề". */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase();
}

/** The items a query finds (all of them for an empty query). */
export function filterItems(query: string, lang: Lang): Item[] {
  const q = fold(query.trim());
  if (q === "") return SLASH_ITEMS;
  return SLASH_ITEMS.filter((i) => fold(i.label[lang]).includes(q) || fold(i.keys).includes(q));
}

/** "/query" right before the cursor, at the start of a line or after a space. */
export function slashMatch(textBefore: string): { query: string; length: number } | null {
  const m = /(?:^|\s)\/([^\s/]{0,20})$/.exec(textBefore);
  return m ? { query: m[1] ?? "", length: (m[1]?.length ?? 0) + 1 } : null;
}

const key = new PluginKey("slashMenu");
let lang: Lang = "vi";
export function setSlashLocale(next: Lang): void {
  lang = next;
}

export const SlashMenu = Extension.create({
  name: "slashMenu",
  addProseMirrorPlugins() {
    const editor = this.editor;
    let menu: HTMLDivElement | null = null;
    let items: Item[] = [];
    let index = 0;
    let range: { from: number; to: number } | null = null;
    let dismissedAt = -1; // the "/" position the person closed with Escape

    const close = () => {
      menu?.remove();
      menu = null;
      range = null;
    };
    const run = (item: Item) => {
      if (!range) return;
      const { from, to } = range;
      close();
      editor.chain().focus().deleteRange({ from, to }).run();
      item.run(editor);
    };
    const render = (view: EditorView) => {
      if (!menu) {
        menu = document.createElement("div");
        menu.className = "slash-menu";
        menu.setAttribute("role", "listbox");
        document.body.appendChild(menu);
      }
      let lastGroup: Group | null = null;
      menu.replaceChildren(
        ...items.flatMap((item, i) => {
          const parts: HTMLElement[] = [];
          if (item.group !== lastGroup) {
            lastGroup = item.group;
            const title = document.createElement("div");
            title.className = "slash-group";
            title.setAttribute("role", "presentation");
            title.textContent = GROUPS.find((g) => g.id === item.group)?.label[lang] ?? "";
            parts.push(title);
          }
          const row = document.createElement("div");
          row.className = "slash-item" + (i === index ? " on" : "");
          row.setAttribute("role", "option");
          row.innerHTML =
            '<span class="slash-icon"></span><span class="slash-text"><b></b><i></i></span>';
          row.querySelector(".slash-icon")!.textContent = item.icon;
          row.querySelector("b")!.textContent = item.label[lang];
          row.querySelector("i")!.textContent = item.hint[lang];
          // mousedown (not click) with preventDefault keeps the editor focused on touch
          row.addEventListener("mousedown", (e) => {
            e.preventDefault();
            run(item);
          });
          parts.push(row);
          return parts;
        }),
      );
      const at = view.coordsAtPos(view.state.selection.from);
      const h = Math.min(menu.offsetHeight, 280);
      const room = window.innerHeight - at.bottom;
      const below = room >= h + 70; // the toolbar floats at the bottom
      menu.style.top = (below ? at.bottom + 6 : Math.max(8, at.top - h - 6)) + "px";
      menu.querySelector(".on")?.scrollIntoView({ block: "nearest" });
    };

    return [
      new Plugin({
        key,
        view: () => ({
          update(view) {
            const { selection } = view.state;
            if (
              !selection.empty ||
              !selection.$from.parent.isTextblock ||
              selection.$from.parent.type.name === "codeBlock"
            ) {
              close();
              return;
            }
            const $from = selection.$from;
            const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\0");
            const found = slashMatch(before);
            if (!found) {
              close();
              dismissedAt = -1;
              return;
            }
            const from = selection.from - found.length;
            if (from === dismissedAt) return;
            const next = filterItems(found.query, lang);
            if (next.length === 0) {
              close();
              return;
            }
            if (next.map((i) => i.id).join() !== items.map((i) => i.id).join()) index = 0;
            items = next;
            range = { from, to: selection.from };
            render(view);
          },
          destroy: close,
        }),
        props: {
          handleKeyDown(view, event) {
            if (!menu || !range) return false;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              index = (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
              render(view);
              return true;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              const item = items[index];
              if (item) run(item);
              return true;
            }
            if (event.key === "Escape") {
              dismissedAt = range.from;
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
