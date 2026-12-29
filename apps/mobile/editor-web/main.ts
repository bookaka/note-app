// Runs INSIDE the web view (P1 spike). Editor A: TipTap (ProseMirror) bound to a Yjs document.
// The Y.Doc lives here, next to the editor, because the binding needs both in one JS context.
// The React Native layer owns persistence and the network and talks to this page over the bridge
// (packages/shared/src/bridge.ts): Yjs updates go out as base64, commands and remote updates come in.
import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import Image from "@tiptap/extension-image";
import * as Y from "yjs";
import {
  attachmentRef,
  base64ToBytes,
  bytesToBase64,
  DOC_FRAGMENT_NAME,
  parseBridgeMessage,
  type BridgeMessage,
} from "@note/shared";
import { baseExtensions } from "./extensions";
import { CURSOR_CSS, localCursor, RemoteCursors, setRemoteCursors } from "./cursors";
import { itemPosition, setTaskBadges, TaskSchedule } from "./task-schedule";
import { insertTextTransaction } from "./insert-text";
import { jsonToMarkdown, looksLikeMarkdown, markdownToJson } from "./markdown";
import { BlockHandle, setHandleLocale, type BlockHandleStorage } from "./block-handle";
import { BubbleMenu, setBubbleLocale, toHref } from "./bubble-menu";
import { NoteLinkMenu, setNoteLinkLocale, setNoteTitles } from "./note-link-menu";
import { NoteLinks, refreshNoteLinks, setLinkTargets } from "./note-links";
import { SlashMenu, setSlashLocale } from "./slash-menu";

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(data: string): void };
    __fromRN?: (raw: string) => void;
    __announce?: () => void;
    __editor?: Editor;
  }
}

const REMOTE = "remote";
const startedAt = performance.now();

const doc = new Y.Doc();

function post(message: BridgeMessage): void {
  const raw = JSON.stringify(message);
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(raw);
  // The web version (P13) runs this page in a sandboxed iframe: messages go to the page around it.
  else if (window.parent !== window) window.parent.postMessage({ noteEditor: raw }, "*");
}

function reportMetrics(extra: { loadMs?: number } = {}): void {
  post({
    type: "metrics",
    docChars: editor.state.doc.textContent.length,
    ...extra,
  });
}

// ---- Attachments (P6) --------------------------------------------------------------------------
// An image's src in the document is att:<id>. The page cannot read the app's files, so it asks the
// app for each one (needAsset) and shows the data URI it gets back. The document is never changed:
// only the <img> element's src is.
const PLACEHOLDER =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#e5e7eb"/></svg>',
  );
const assets = new Map<string, string>();
const waiting = new Map<string, Set<HTMLImageElement>>();

function showImage(img: HTMLImageElement, src: unknown): void {
  const id = typeof src === "string" ? attachmentRef(src) : null;
  if (!id) {
    img.src = typeof src === "string" ? src : "";
    return;
  }
  const known = assets.get(id);
  if (known !== undefined) {
    img.src = known || PLACEHOLDER;
    return;
  }
  img.src = PLACEHOLDER;
  let set = waiting.get(id);
  if (!set) {
    set = new Set();
    waiting.set(id, set);
    post({ type: "needAsset", id });
  }
  set.add(img);
}

const ImageWithAssets = Image.extend({
  addNodeView() {
    return ({ node }) => {
      const img = document.createElement("img");
      img.alt = "";
      // The web version shows the picture larger when it is clicked.
      img.addEventListener("click", () => {
        const id = typeof node.attrs.src === "string" ? attachmentRef(node.attrs.src) : null;
        if (id) post({ type: "viewImage", id });
      });
      showImage(img, node.attrs.src);
      return {
        dom: img,
        update: (next) => {
          if (next.type.name !== "image") return false;
          showImage(img, next.attrs.src);
          return true;
        },
        ignoreMutation: () => true, // our own src changes are not document edits
      };
    };
  },
}).configure({ allowBase64: true });

const element = document.getElementById("editor");
if (!element) throw new Error("editor element is missing");

const editor = new Editor({
  element,
  extensions: [
    // The same schema as baseExtensions; only the image's view differs.
    ...baseExtensions.filter((e) => e.name !== "image"),
    ImageWithAssets,
    Collaboration.configure({ document: doc, field: DOC_FRAGMENT_NAME }),
    RemoteCursors,
    TaskSchedule.configure({
      onSchedule: (itemKey, text) => post({ type: "scheduleItem", key: itemKey, text }),
    }),
    SlashMenu,
    NoteLinkMenu,
    NoteLinks.configure({ onOpen: (title) => post({ type: "openNoteLink", title }) }),
    BubbleMenu,
    BlockHandle,
  ],
  editorProps: {
    // Pasting Markdown text (from a chat, a README, another note app) makes real blocks. Pasting
    // from a web page or another rich source keeps its own formatting.
    handlePaste(_view, event) {
      const data = event.clipboardData;
      const text = data?.getData("text/plain") ?? "";
      const html = data?.getData("text/html") ?? "";
      const richBlocks = /<(h[1-6]|ul|ol|li|table|blockquote|pre)[\s>]/i.test(html);
      if (richBlocks || !looksLikeMarkdown(text)) return false;
      insertMarkdown(text);
      return true;
    },
  },
});

/** Puts Markdown in at the cursor as blocks (a heading, a list, a checklist, code…). */
function insertMarkdown(markdown: string): void {
  const content = markdownToJson(markdown).content;
  if (content && content.length > 0) editor.chain().focus().insertContent(content).run();
}
window.__editor = editor;

// The web version (the page around this one is a browser): files pasted or dropped into the note go to
// the page, which keeps them as attachments and puts them back as images and file chips.
const MAX_PASTED_BYTES = 10 * 1024 * 1024;
function sendFiles(files: FileList | null | undefined): boolean {
  if (!files || files.length === 0 || window.parent === window || window.ReactNativeWebView)
    return false;
  let taken = false;
  for (const file of Array.from(files)) {
    if (file.size > MAX_PASTED_BYTES) continue;
    taken = true;
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      post({
        type: "pasteFile",
        name: file.name || "file",
        mime: file.type || "application/octet-stream",
        data: url.slice(url.indexOf(",") + 1),
      });
    };
    reader.readAsDataURL(file);
  }
  return taken;
}
// "Image" in the / menu: the phone app opens its own picker; in a browser the page asks for a file.
window.addEventListener("editor:pick-image", (e) => {
  const camera = (e as CustomEvent<{ camera?: boolean }>).detail?.camera === true;
  if (window.ReactNativeWebView) {
    post(camera ? { type: "pickImage", source: "camera" } : { type: "pickImage" });
    return;
  }
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  if (camera) input.setAttribute("capture", "environment"); // a phone's browser opens its camera
  input.addEventListener("change", () => sendFiles(input.files));
  input.click();
});
editor.view.dom.addEventListener(
  "paste",
  (e) => {
    if (e.clipboardData && sendFiles(e.clipboardData.files)) {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  true,
);
editor.view.dom.addEventListener(
  "drop",
  (e) => {
    if (e.dataTransfer && sendFiles(e.dataTransfer.files)) {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  true,
);

// ---- Live cursors (P11) ------------------------------------------------------------------------
{
  const style = document.createElement("style");
  style.textContent = CURSOR_CSS;
  document.head.appendChild(style);
}
let lastCursor: string | null = null;
let cursorTimer: ReturnType<typeof setTimeout> | null = null;
/** Posts the selection at most every 150 ms, and only when it changed. */
function reportCursor(): void {
  if (cursorTimer) return;
  cursorTimer = setTimeout(() => {
    cursorTimer = null;
    const next = editor.isFocused ? localCursor(editor.state) : null;
    if (next === lastCursor) return;
    lastCursor = next;
    post({ type: "cursor", cursor: next });
  }, 150);
}
editor.on("selectionUpdate", reportCursor);
editor.on("focus", reportCursor);
editor.on("blur", reportCursor);

// A tap on a file chip (a link to att:<id>) asks the app to open the file.
element.addEventListener("click", (event) => {
  const link = (event.target as Element | null)?.closest?.("a[href]");
  const id = link ? attachmentRef(link.getAttribute("href") ?? "") : null;
  if (!id) return;
  event.preventDefault();
  post({ type: "openAsset", id });
});

// Local edits (anything not marked REMOTE) go to the React Native layer.
doc.on("update", (update: Uint8Array, origin: unknown) => {
  if (origin === REMOTE) return;
  post({ type: "update", update: bytesToBase64(update) });
});

// ---- Opened from a task: scroll to its checklist item ---------------------------------------------
let wanted: string | null = null;
let shown: string | null = null;
/** Shows the wanted item once it is in the page (the note may still be loading when it is asked for). */
function showWanted(): void {
  if (wanted === null) return;
  const pos = itemPosition(editor.state, wanted);
  const el = pos === null ? null : editor.view.nodeDOM(pos);
  if (!(el instanceof HTMLElement)) return;
  shown = wanted;
  wanted = null;
  el.scrollIntoView({ block: "center" });
  // an animation, not a class: the editor would take a changed attribute for an edit
  const tint = getComputedStyle(document.documentElement).getPropertyValue("--accent-soft").trim();
  el.animate([{ backgroundColor: tint || "#ffe1ec" }, { backgroundColor: "transparent" }], {
    duration: 1800,
    easing: "ease-in",
  });
}
editor.on("transaction", () => {
  if (wanted !== null) requestAnimationFrame(showWanted);
});

function handle(message: BridgeMessage): void {
  switch (message.type) {
    case "init":
      Y.applyUpdate(doc, base64ToBytes(message.state), REMOTE);
      reportMetrics({ loadMs: Math.round(performance.now() - startedAt) });
      break;
    case "update":
      Y.applyUpdate(doc, base64ToBytes(message.update), REMOTE);
      break;
    case "command":
      if (message.command.name === "insertText") {
        editor.commands.focus();
        const tr = insertTextTransaction(editor.state, message.command.text);
        if (tr) editor.view.dispatch(tr);
      } else if (message.command.name === "insertMarkdown") {
        insertMarkdown(message.command.markdown);
      } else if (message.command.name === "insertImage") {
        editor.chain().focus().setImage({ src: message.command.uri }).run();
      } else {
        const { id, label } = message.command;
        editor
          .chain()
          .focus()
          .insertContent([
            {
              type: "text",
              text: `📎 ${label}`,
              marks: [{ type: "link", attrs: { href: `att:${id}` } }],
            },
            { type: "text", text: " " },
          ])
          .run();
      }
      break;
    case "noteTitles":
      setNoteTitles(message.titles);
      setLinkTargets(message.titles);
      refreshNoteLinks(editor.view);
      break;
    case "locale":
      setNoteLinkLocale(message.lang);
      setSlashLocale(message.lang);
      setBubbleLocale(message.lang);
      setHandleLocale(message.lang);
      break;
    case "getMarkdown":
      post({ type: "markdown", markdown: jsonToMarkdown(editor.getJSON()) });
      break;
    case "cursors":
      setRemoteCursors(editor.view, message.cursors);
      break;
    case "showItem":
      // the app asks again each time the page says it is ready; once is enough
      if (message.key === shown) break;
      wanted = message.key;
      requestAnimationFrame(showWanted);
      break;
    case "taskBadges":
      setTaskBadges(editor.view, message.badges);
      break;
    case "theme": {
      const root = document.documentElement;
      const t = message.theme;
      root.style.setProperty("--bg", t.bg);
      root.style.setProperty("--text", t.text);
      root.style.setProperty("--muted", t.muted);
      root.style.setProperty("--accent", t.accent);
      root.style.setProperty("--accent-soft", t.accentSoft);
      root.style.setProperty("--hairline", t.hairline);
      root.style.setProperty("--fill", t.fill);
      root.style.setProperty("--surface", t.surface);
      root.style.setProperty("--glass", t.glass);
      root.style.colorScheme = t.dark ? "dark" : "light";
      break;
    }
    case "asset": {
      assets.set(message.id, message.uri);
      for (const img of waiting.get(message.id) ?? []) img.src = message.uri || PLACEHOLDER;
      waiting.delete(message.id);
      break;
    }
    default:
      break;
  }
}

// Called by the React Native layer through injectJavaScript: the argument is a JSON string.
window.__fromRN = (raw: string) => {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    console.warn("editor-web: dropped a message that is not JSON", error);
    return;
  }
  const parsed = parseBridgeMessage(json);
  if (!parsed.ok) {
    console.warn("editor-web: dropped an invalid message: " + parsed.reason);
    return;
  }
  try {
    handle(parsed.message);
  } catch (error) {
    console.warn("editor-web: could not handle a message", error);
  }
};

// The web version sends its messages to the page as `{ noteEditorHost: <the same JSON string> }`.
window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window.parent) return;
  const data = event.data as { noteEditorHost?: unknown } | null;
  if (data && typeof data.noteEditorHost === "string") window.__fromRN?.(data.noteEditorHost);
});

// ---- Spike-only test toolbar (formatting, image, 100,000-character fixture) -------------------

// URL-encoded (not btoa): btoa throws on characters outside Latin-1, such as Vietnamese letters.
const SAMPLE_IMAGE =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120">' +
      '<rect width="240" height="120" fill="#4f46e5"/>' +
      '<text x="120" y="68" font-size="28" fill="white" text-anchor="middle">Hình mẫu</text></svg>',
  );

function loadFixture(): void {
  const start = performance.now();
  const paragraphs = Array.from({ length: 1000 }, (_, index) => ({
    type: "paragraph",
    content: [{ type: "text", text: "Đoạn " + index + ": " + "chữ ".repeat(24) }],
  }));
  editor.chain().focus().insertContent(paragraphs).run();
  reportMetrics({ loadMs: Math.round(performance.now() - start) });
}

// Table tools: shown while the cursor is in a table.
const tableTools = document.getElementById("tabletools");
function showTableTools(): void {
  if (tableTools) tableTools.hidden = !editor.isActive("table");
}
editor.on("selectionUpdate", showTableTools);
editor.on("transaction", showTableTools);
tableTools?.querySelectorAll<HTMLButtonElement>("button[data-table]").forEach((button) => {
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", () => {
    const chain = editor.chain().focus();
    switch (button.dataset.table) {
      case "addRowAfter":
        chain.addRowAfter().run();
        break;
      case "addColumnAfter":
        chain.addColumnAfter().run();
        break;
      case "deleteRow":
        chain.deleteRow().run();
        break;
      case "deleteColumn":
        chain.deleteColumn().run();
        break;
      case "deleteTable":
        chain.deleteTable().run();
        break;
    }
  });
});

// ---- Link box: the toolbar's link button opens a one-line box above it ---------------------------
const linkBar = document.getElementById("linkbar") as HTMLDivElement;
const linkInput = document.getElementById("linkinput") as HTMLInputElement;
function openLinkBar(): void {
  linkInput.value = (editor.getAttributes("link").href as string | undefined) ?? "";
  linkBar.hidden = false;
  linkInput.focus();
}
function closeLinkBar(): void {
  linkBar.hidden = true;
  editor.commands.focus();
}
function applyLink(): void {
  const href = toHref(linkInput.value);
  const chain = editor.chain().focus();
  if (href === "") {
    chain.extendMarkRange("link").unsetLink().run();
  } else if (editor.state.selection.empty && !editor.isActive("link")) {
    // nothing selected: the address itself becomes the text of the link
    chain
      .insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] })
      .run();
  } else {
    chain.extendMarkRange("link").setLink({ href }).run();
  }
  linkBar.hidden = true;
}
linkInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    applyLink();
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeLinkBar();
  }
});
document.getElementById("linkok")?.addEventListener("click", applyLink);

/** Indents (or lifts) the list item or checklist item the cursor is in. */
function shift(direction: "in" | "out"): void {
  const chain = editor.chain().focus();
  for (const type of ["taskItem", "listItem"] as const) {
    if (!editor.isActive(type)) continue;
    if (direction === "in") chain.sinkListItem(type).run();
    else chain.liftListItem(type).run();
    return;
  }
}

const actions: Record<string, (button: HTMLButtonElement) => void> = {
  block: (button) =>
    (editor.storage as unknown as { blockHandle: BlockHandleStorage }).blockHandle.openForCursor?.(
      button,
    ),
  code: () => editor.chain().focus().toggleCode().run(),
  quote: () => editor.chain().focus().toggleBlockquote().run(),
  link: openLinkBar,
  indent: () => shift("in"),
  outdent: () => shift("out"),
  h2: () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
  bold: () => editor.chain().focus().toggleBold().run(),
  italic: () => editor.chain().focus().toggleItalic().run(),
  bullets: () => editor.chain().focus().toggleBulletList().run(),
  numbers: () => editor.chain().focus().toggleOrderedList().run(),
  tasks: () => editor.chain().focus().toggleTaskList().run(),
  image: () => editor.chain().focus().setImage({ src: SAMPLE_IMAGE }).run(),
  undo: () => editor.chain().focus().undo().run(),
  redo: () => editor.chain().focus().redo().run(),
  fixture: loadFixture,
};

document.querySelectorAll<HTMLButtonElement>("button[data-action]").forEach((button) => {
  // mousedown + preventDefault keeps the editor focused (and the keyboard open) on touch.
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", () => actions[button.dataset.action ?? ""]?.(button));
});

// The buttons that are on (the cursor is in bold text, in a list, ...) look pressed.
const ACTIVE: Record<string, () => boolean> = {
  h2: () => editor.isActive("heading"),
  bold: () => editor.isActive("bold"),
  italic: () => editor.isActive("italic"),
  code: () => editor.isActive("code"),
  link: () => editor.isActive("link"),
  bullets: () => editor.isActive("bulletList"),
  numbers: () => editor.isActive("orderedList"),
  tasks: () => editor.isActive("taskList"),
  quote: () => editor.isActive("blockquote"),
};
function showActive(): void {
  document.querySelectorAll<HTMLButtonElement>("#toolbar button[data-action]").forEach((button) => {
    const on = ACTIVE[button.dataset.action ?? ""]?.() ?? false;
    button.classList.toggle("on", on);
    if (button.dataset.action && button.dataset.action in ACTIVE)
      button.setAttribute("aria-pressed", String(on));
  });
}
editor.on("selectionUpdate", showActive);
editor.on("transaction", showActive);
showActive();

// The page may finish loading before the app is listening, so a startup message can be lost.
// The app calls this again from the web view's onLoadEnd; it is safe to call repeatedly.
function announce(): void {
  reportMetrics({ loadMs: Math.round(performance.now() - startedAt) });
  post({ type: "ready" });
}
window.__announce = announce;
announce();

// On Android the on-screen keyboard shrinks and pans only the VISUAL viewport (the layout viewport
// keeps its size), which pushed the toolbar out of view. Keep the page inside what is visible.
const visualViewport = window.visualViewport;
function fitToVisualViewport(): void {
  if (!visualViewport) return;
  const style = document.body.style;
  style.top = visualViewport.offsetTop + "px";
  style.bottom = "auto";
  style.height = visualViewport.height + "px";
}
visualViewport?.addEventListener("resize", fitToVisualViewport);
visualViewport?.addEventListener("scroll", fitToVisualViewport);
fitToVisualViewport();
