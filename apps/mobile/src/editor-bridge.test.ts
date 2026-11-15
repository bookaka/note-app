import { describe, expect, it, vi } from "vitest";
import type { BridgeMessage } from "@note/shared";
import { EditorBridge } from "./editor-bridge";

const BACKSLASH = String.fromCharCode(92);
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);

function setup() {
  const injected: string[] = [];
  const bridge = new EditorBridge({ inject: (script) => injected.push(script) });
  const received: BridgeMessage[] = [];
  bridge.onMessage((message) => received.push(message));
  return { bridge, injected, received };
}

describe("EditorBridge", () => {
  it("sends a message by injecting a call that carries it as a safe JSON string", () => {
    const { bridge, injected } = setup();
    // Quotes, backslashes, newlines, </script> and the unicode line separators must not break out.
    const text = `He said "xin chào"
${BACKSLASH} </script> ${LINE_SEPARATOR} ${PARAGRAPH_SEPARATOR} end`;
    bridge.send({ type: "command", command: { name: "insertText", text } });
    expect(injected.length).toBe(1);
    const script = injected[0] ?? "";
    expect(script.startsWith("window.__fromRN(")).toBe(true);
    expect(script.endsWith("); true;")).toBe(true);
    const argument = script.slice("window.__fromRN(".length, script.length - "); true;".length);
    // The argument is a JSON string literal holding the JSON message: decoding it twice restores it.
    const decoded = JSON.parse(JSON.parse(argument));
    expect(decoded).toEqual({ type: "command", command: { name: "insertText", text } });
    expect(script).not.toContain("</script>");
    expect(script).not.toContain(LINE_SEPARATOR);
    expect(script).not.toContain(PARAGRAPH_SEPARATOR);
  });

  it("delivers valid messages from the web view", () => {
    const { bridge, received } = setup();
    bridge.handleRawMessage(JSON.stringify({ type: "ready" }));
    bridge.handleRawMessage(JSON.stringify({ type: "update", update: "AAEC" }));
    expect(received).toEqual([{ type: "ready" }, { type: "update", update: "AAEC" }]);
  });

  it("drops messages that are not JSON, not valid, or not strings, and keeps working", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { bridge, received } = setup();
    bridge.handleRawMessage("not json");
    bridge.handleRawMessage(JSON.stringify({ type: "nope" }));
    bridge.handleRawMessage(JSON.stringify({ type: "update", update: "not base64!!" }));
    bridge.handleRawMessage(42 as unknown as string);
    expect(received).toEqual([]);
    expect(warn).toHaveBeenCalled();
    bridge.handleRawMessage(JSON.stringify({ type: "ready" }));
    expect(received).toEqual([{ type: "ready" }]);
    warn.mockRestore();
  });

  it("stops delivering after unsubscribe", () => {
    const { bridge, received } = setup();
    const extra: BridgeMessage[] = [];
    const off = bridge.onMessage((message) => extra.push(message));
    bridge.handleRawMessage(JSON.stringify({ type: "ready" }));
    off();
    bridge.handleRawMessage(JSON.stringify({ type: "ready" }));
    expect(extra.length).toBe(1);
    expect(received.length).toBe(2);
  });
});
