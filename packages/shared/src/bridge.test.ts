import { describe, expect, it } from "vitest";
import {
  attachmentRef,
  MAX_INSERT_TEXT_CHARS,
  MAX_PAYLOAD_CHARS,
  parseBridgeMessage,
  parseServerMessage,
} from "./bridge";

describe("parseBridgeMessage", () => {
  it("accepts valid messages", () => {
    expect(parseBridgeMessage({ type: "ready" })).toEqual({ ok: true, message: { type: "ready" } });
    expect(parseBridgeMessage({ type: "init", state: "AAEC" }).ok).toBe(true);
    expect(parseBridgeMessage({ type: "update", update: "AAEC" }).ok).toBe(true);
    expect(
      parseBridgeMessage({ type: "command", command: { name: "insertText", text: "xin chào" } }).ok,
    ).toBe(true);
    expect(
      parseBridgeMessage({
        type: "command",
        command: { name: "insertImage", uri: "file:///a.png" },
      }).ok,
    ).toBe(true);
    expect(parseBridgeMessage({ type: "metrics", loadMs: 12, docChars: 100000 }).ok).toBe(true);
  });

  it("rejects non-objects, missing type and unknown types", () => {
    for (const bad of [null, undefined, 5, "x", [], {}, { type: "nope" }, { type: 3 }]) {
      expect(parseBridgeMessage(bad).ok).toBe(false);
    }
  });

  it("rejects wrong payload shapes", () => {
    expect(parseBridgeMessage({ type: "update" }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "update", update: 5 }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "init", state: "not base64!!" }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "command", command: { name: "insertText" } }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "command", command: { name: "other" } }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "metrics", loadMs: "slow" }).ok).toBe(false);
  });

  it("rejects oversized payloads and text", () => {
    const tooBig = "A".repeat(MAX_PAYLOAD_CHARS + 4);
    expect(parseBridgeMessage({ type: "update", update: tooBig }).ok).toBe(false);
    expect(
      parseBridgeMessage({
        type: "command",
        command: { name: "insertText", text: "x".repeat(MAX_INSERT_TEXT_CHARS + 1) },
      }).ok,
    ).toBe(false);
  });

  it("gives a reason when rejecting", () => {
    const result = parseBridgeMessage({ type: "nope" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason.length).toBeGreaterThan(0);
  });
});

describe("parseServerMessage", () => {
  it("accepts state-vector and update messages", () => {
    expect(parseServerMessage({ type: "sv", data: "AAEC" }).ok).toBe(true);
    expect(parseServerMessage({ type: "update", data: "AAEC" }).ok).toBe(true);
  });

  it("rejects malformed server messages", () => {
    for (const bad of [
      null,
      {},
      { type: "sv" },
      { type: "update", data: 1 },
      { type: "x", data: "AA" },
    ]) {
      expect(parseServerMessage(bad).ok).toBe(false);
    }
    expect(parseServerMessage({ type: "update", data: "A".repeat(MAX_PAYLOAD_CHARS + 4) }).ok).toBe(
      false,
    );
  });
});

describe("attachment messages (P6)", () => {
  const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

  it("reads att: references and nothing else", () => {
    expect(attachmentRef(`att:${ID}`)).toBe(ID);
    expect(attachmentRef(`att:${ID}x`)).toBeNull();
    expect(attachmentRef("https://example.com/a.png")).toBeNull();
    expect(attachmentRef("att:../../etc/passwd")).toBeNull();
  });

  it("accepts asset requests and answers with an image data URI or nothing", () => {
    expect(parseBridgeMessage({ type: "needAsset", id: ID })).toEqual({
      ok: true,
      message: { type: "needAsset", id: ID },
    });
    expect(parseBridgeMessage({ type: "openAsset", id: ID }).ok).toBe(true);
    expect(parseBridgeMessage({ type: "needAsset", id: "x" }).ok).toBe(false);
    expect(
      parseBridgeMessage({ type: "asset", id: ID, uri: "data:image/png;base64,AAAA" }).ok,
    ).toBe(true);
    expect(parseBridgeMessage({ type: "asset", id: ID, uri: "" }).ok).toBe(true);
    // Never a page, a script or another scheme into the editor.
    for (const uri of [
      "data:text/html;base64,PHNjcmlwdD4=",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "javascript:alert(1)",
      "file:///data/x.png",
    ]) {
      expect(parseBridgeMessage({ type: "asset", id: ID, uri }).ok, uri).toBe(false);
    }
  });

  it("validates the file chip command", () => {
    expect(
      parseBridgeMessage({
        type: "command",
        command: { name: "insertFile", id: ID, label: "a.pdf" },
      }).ok,
    ).toBe(true);
    expect(
      parseBridgeMessage({
        type: "command",
        command: { name: "insertFile", id: "nope", label: "a" },
      }).ok,
    ).toBe(false);
    expect(
      parseBridgeMessage({
        type: "command",
        command: { name: "insertFile", id: ID, label: "x".repeat(301) },
      }).ok,
    ).toBe(false);
  });
});
