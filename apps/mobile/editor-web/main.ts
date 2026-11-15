// Runs INSIDE the web view (P1 spike). Editor A: TipTap (ProseMirror) bound to a Yjs document.
// The Y.Doc lives here, next to the editor, because the binding needs both in one JS context.
// The React Native layer owns persistence and the network and talks to this page over the bridge
// (packages/shared/src/bridge.ts): Yjs updates go out as base64, commands and remote updates come in.
import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import * as Y from "yjs";
import {
  base64ToBytes,
  bytesToBase64,
  DOC_FRAGMENT_NAME,
  parseBridgeMessage,
  type BridgeMessage,
} from "@note/shared";
import { baseExtensions } from "./extensions";
import { insertTextTransaction } from "./insert-text";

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
}

function reportMetrics(extra: { loadMs?: number } = {}): void {
  post({
    type: "metrics",
    docChars: editor.state.doc.textContent.length,
    ...extra,
  });
}

const element = document.getElementById("editor");
if (!element) throw new Error("editor element is missing");

const editor = new Editor({
  element,
  extensions: [
    ...baseExtensions,
    Collaboration.configure({ document: doc, field: DOC_FRAGMENT_NAME }),
  ],
});
window.__editor = editor;

// Local edits (anything not marked REMOTE) go to the React Native layer.
doc.on("update", (update: Uint8Array, origin: unknown) => {
  if (origin === REMOTE) return;
  post({ type: "update", update: bytesToBase64(update) });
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
      } else {
        editor.chain().focus().setImage({ src: message.command.uri }).run();
      }
      break;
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

const actions: Record<string, () => void> = {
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
  button.addEventListener("click", () => actions[button.dataset.action ?? ""]?.());
});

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
