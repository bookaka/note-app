/**
 * Bridge between the React Native layer and the editor web view (P1 spike, provisional).
 *
 * To the web view: `send` injects a call to `window.__fromRN` with the message as a JSON string.
 * From the web view: the web view posts a JSON string; `handleRawMessage` validates it and hands
 * valid messages to listeners. Anything malformed is dropped and logged, never thrown.
 */
import { parseBridgeMessage, type BridgeMessage } from "@note/shared";

export interface EditorBridgeOptions {
  /** Run a JavaScript snippet inside the web view (WebView.injectJavaScript). */
  inject: (script: string) => void;
}

type Listener = (message: BridgeMessage) => void;

const BACKSLASH = String.fromCharCode(92);
const LINE_SEPARATOR = 0x2028;
const PARAGRAPH_SEPARATOR = 0x2029;

/** Characters that are valid inside a JSON string but break a JavaScript string literal. */
const SEPARATORS = new RegExp(
  "[" + String.fromCharCode(LINE_SEPARATOR, PARAGRAPH_SEPARATOR) + "]",
  "g",
);

export class EditorBridge {
  private readonly inject: (script: string) => void;
  private readonly listeners = new Set<Listener>();

  constructor(options: EditorBridgeOptions) {
    this.inject = options.inject;
  }

  /** Send a message to the editor in the web view. */
  send(message: BridgeMessage): void {
    // Double encoding makes the message a plain string literal, so its content can never be run.
    const literal = JSON.stringify(JSON.stringify(message))
      .replace(SEPARATORS, (c) =>
        c.charCodeAt(0) === LINE_SEPARATOR ? BACKSLASH + "u2028" : BACKSLASH + "u2029",
      )
      .replace(/<\/(script)/gi, (_match, tag: string) => "<" + BACKSLASH + "/" + tag);
    this.inject(`window.__fromRN(${literal}); true;`);
  }

  /** Receive the raw string the web view posted. */
  handleRawMessage(raw: unknown): void {
    if (typeof raw !== "string") {
      console.warn("editor-bridge: dropped a message that is not a string");
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (error) {
      console.warn(`editor-bridge: dropped a message that is not JSON: ${errorName(error)}`);
      return;
    }
    const parsed = parseBridgeMessage(json);
    if (!parsed.ok) {
      console.warn(`editor-bridge: dropped an invalid message: ${parsed.reason}`);
      return;
    }
    for (const listener of this.listeners) listener(parsed.message);
  }

  /** Listen for valid messages from the web view. Returns a function that stops listening. */
  onMessage(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "";
}
