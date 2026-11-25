/**
 * The editor page runs in a sandboxed iframe (no access to this page's storage or tokens). This
 * bridge speaks the same messages as the app's EditorBridge, over postMessage: to the frame as
 * `{ noteEditorHost: <JSON string> }`, from it as `{ noteEditor: <JSON string> }`.
 */
import { parseBridgeMessage, type BridgeMessage } from "@note/shared";
import type { BridgeLike } from "../../mobile/src/doc-host";

type Listener = (message: BridgeMessage) => void;

export class FrameBridge implements BridgeLike {
  private readonly listeners = new Set<Listener>();
  private readonly queue: string[] = [];
  private frame: HTMLIFrameElement | null = null;
  private ready = false;
  private readonly onWindowMessage = (event: MessageEvent) => {
    if (!this.frame || event.source !== this.frame.contentWindow) return;
    const data = event.data as { noteEditor?: unknown } | null;
    if (!data || typeof data.noteEditor !== "string") return;
    let json: unknown;
    try {
      json = JSON.parse(data.noteEditor);
    } catch {
      return;
    }
    const parsed = parseBridgeMessage(json);
    if (!parsed.ok) return;
    if (parsed.message.type === "ready") {
      this.ready = true;
      for (const raw of this.queue.splice(0)) this.post(raw);
    }
    for (const l of [...this.listeners]) l(parsed.message);
  };

  attach(frame: HTMLIFrameElement | null): void {
    this.frame = frame;
    this.ready = false;
    if (frame) window.addEventListener("message", this.onWindowMessage);
    else window.removeEventListener("message", this.onWindowMessage);
  }

  send(message: BridgeMessage): void {
    const raw = JSON.stringify(message);
    if (this.ready) this.post(raw);
    else this.queue.push(raw);
  }

  onMessage(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private post(raw: string): void {
    this.frame?.contentWindow?.postMessage({ noteEditorHost: raw }, "*");
  }
}
