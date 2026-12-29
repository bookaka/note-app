// The "[[" menu: type [[ and the titles of your other notes appear; keep typing to narrow the list
// and pick one with the arrows and Enter (or a tap) to write [[Title]]. A note links to another one
// by that text alone (see store/links.ts), so this only saves typing the title right.
//
// If nothing matches, the last row writes what was typed as the title, so [[A new idea]] can be
// made first and the note it names created from the chip that appears under the title.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { fold } from "./slash-menu";

type Lang = "vi" | "en";

let lang: Lang = "vi";
export function setNoteLinkLocale(next: Lang): void {
  lang = next;
}

let titles: string[] = [];
/** The titles of the other notes, sent by the app. */
export function setNoteTitles(next: string[]): void {
  titles = next;
}

const MAX_SHOWN = 8;

/** "[[quer" right before the cursor: the part after the brackets, and how long all of it is. */
export function linkMatch(textBefore: string): { query: string; length: number } | null {
  const m = /\[\[([^\]\n[]{0,60})$/.exec(textBefore);
  return m ? { query: m[1] ?? "", length: (m[1]?.length ?? 0) + 2 } : null;
}

/** The titles a query finds: all that contain it (without accents or case), those that start with it first. */
export function findTitles(query: string, all: string[]): string[] {
  const q = fold(query.trim());
  const seen = new Set<string>();
  const hits: { title: string; starts: boolean }[] = [];
  for (const title of all) {
    const key = fold(title);
    if (title.trim() === "" || seen.has(key)) continue;
    if (q === "" || key.includes(q)) {
      seen.add(key);
      hits.push({ title, starts: key.startsWith(q) });
    }
  }
  hits.sort((a, b) => Number(b.starts) - Number(a.starts));
  return hits.slice(0, MAX_SHOWN).map((h) => h.title);
}

const key = new PluginKey("noteLinkMenu");

interface Row {
  title: string;
  /** The row that writes the typed words as a new title. */
  fresh: boolean;
}

export const NoteLinkMenu = Extension.create({
  name: "noteLinkMenu",
  addProseMirrorPlugins() {
    const editor = this.editor;
    let menu: HTMLDivElement | null = null;
    let rows: Row[] = [];
    let index = 0;
    let range: { from: number; to: number } | null = null;
    let dismissedAt = -1;
    let byPointer = false; // the cursor was last moved by a click or a tap, not by the keys

    const close = () => {
      menu?.remove();
      menu = null;
      range = null;
    };
    const choose = (row: Row) => {
      if (!range) return;
      const { from } = range;
      let to = range.to;
      close();
      // the closing brackets may already be there (the cursor was put inside a pair): replace them too
      const doc = editor.state.doc;
      if (to + 2 <= doc.content.size && doc.textBetween(to, to + 2, undefined, "\0") === "]]")
        to += 2;
      editor.chain().focus().deleteRange({ from, to }).insertContent(`[[${row.title}]]`).run();
    };
    const render = (view: EditorView) => {
      if (!menu) {
        menu = document.createElement("div");
        menu.className = "slash-menu";
        menu.setAttribute("role", "listbox");
        document.body.appendChild(menu);
      }
      menu.replaceChildren(
        ...rows.map((row, i) => {
          const el = document.createElement("div");
          el.className = "slash-item" + (i === index ? " on" : "");
          el.setAttribute("role", "option");
          el.innerHTML =
            '<span class="slash-icon"></span><span class="slash-text"><b></b><i></i></span>';
          el.querySelector(".slash-icon")!.textContent = row.fresh ? "+" : "↗";
          el.querySelector("b")!.textContent = row.title;
          el.querySelector("i")!.textContent = row.fresh
            ? lang === "vi"
              ? "Viết liên kết với tiêu đề này"
              : "Link with this title"
            : lang === "vi"
              ? "Liên kết tới ghi chú"
              : "Link to the note";
          el.addEventListener("mousedown", (e) => {
            e.preventDefault();
            choose(row);
          });
          return el;
        }),
      );
      const at = view.coordsAtPos(view.state.selection.from);
      const h = Math.min(menu.offsetHeight, 280);
      const below = window.innerHeight - at.bottom >= h + 70;
      menu.style.top = (below ? at.bottom + 6 : Math.max(8, at.top - h - 6)) + "px";
      menu.querySelector(".on")?.scrollIntoView({ block: "nearest" });
    };

    return [
      new Plugin({
        key,
        view: () => ({
          update(view, prev) {
            const { selection } = view.state;
            // The menu opens while typing "[[" (or moving into a link with the keys, to change it),
            // never because a link was clicked or tapped: that opens the note.
            if (!menu && view.state.doc.eq(prev.doc) && byPointer) return;
            if (!selection.empty || !selection.$from.parent.isTextblock) return close();
            if (selection.$from.parent.type.name === "codeBlock") return close();
            const before = selection.$from.parent.textBetween(
              0,
              selection.$from.parentOffset,
              undefined,
              "\0",
            );
            const found = linkMatch(before);
            if (!found) {
              close();
              dismissedAt = -1;
              return;
            }
            const from = selection.from - found.length;
            if (from === dismissedAt) return;
            const hits = findTitles(found.query, titles);
            const typed = found.query.trim();
            const next: Row[] = hits.map((title) => ({ title, fresh: false }));
            if (typed !== "" && !hits.some((t) => fold(t) === fold(typed)))
              next.push({ title: typed, fresh: true });
            if (next.length === 0) return close();
            if (next.map((r) => r.title).join("|") !== rows.map((r) => r.title).join("|"))
              index = 0;
            rows = next;
            range = { from, to: selection.from };
            render(view);
          },
          destroy: close,
        }),
        props: {
          handleDOMEvents: {
            mousedown() {
              byPointer = true;
              return false;
            },
            touchstart() {
              byPointer = true;
              return false;
            },
            keydown() {
              byPointer = false;
              return false;
            },
          },
          handleKeyDown(view, event) {
            if (!menu || !range) return false;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              index = (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
              render(view);
              return true;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              const row = rows[index];
              if (row) choose(row);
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
