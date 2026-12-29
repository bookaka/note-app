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
    expect(parseBridgeMessage({ type: "viewImage", id: ID }).ok).toBe(true);
    expect(parseBridgeMessage({ type: "viewImage", id: "nope" }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "openNoteLink", title: "AWS | Tuần 1" }).ok).toBe(true);
    expect(parseBridgeMessage({ type: "openNoteLink", title: "" }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "openNoteLink", title: "a]]b" }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "openNoteLink", title: "x".repeat(201) }).ok).toBe(false);
    expect(
      parseBridgeMessage({ type: "pasteFile", name: "a.png", mime: "image/png", data: "AAAA" }).ok,
    ).toBe(true);
    expect(
      parseBridgeMessage({
        type: "pasteFile",
        name: "a.png",
        mime: "image/png",
        data: "not base64!",
      }).ok,
    ).toBe(false);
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

describe("P14 bridge messages", () => {
  const theme = {
    dark: true,
    bg: "#0E0F13",
    text: "#F2F3F7",
    muted: "rgba(160,164,178,1)",
    accent: "#97A1F5",
    accentSoft: "rgba(151,161,245,0.18)",
    hairline: "rgba(255,255,255,0.09)",
    fill: "rgba(255,255,255,0.08)",
    surface: "#1A1B21",
    glass: "rgba(40,42,52,0.55)",
  };
  it("accepts a theme and refuses anything that is not a plain color", () => {
    expect(parseBridgeMessage({ type: "theme", theme }).ok).toBe(true);
    expect(
      parseBridgeMessage({ type: "theme", theme: { ...theme, bg: "red; background:url(x)" } }).ok,
    ).toBe(false);
    expect(
      parseBridgeMessage({ type: "theme", theme: { ...theme, accent: "url(javascript:1)" } }).ok,
    ).toBe(false);
    expect(parseBridgeMessage({ type: "theme", theme: { ...theme, dark: "yes" } }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "theme", theme: { dark: true } }).ok).toBe(false);
  });
  it("accepts task badges and a schedule request, with limits", () => {
    expect(
      parseBridgeMessage({
        type: "taskBadges",
        badges: [{ key: "12:3", label: "14:00", tone: "accent" }],
      }).ok,
    ).toBe(true);
    expect(
      parseBridgeMessage({
        type: "taskBadges",
        badges: [{ key: "x", label: "14:00", tone: "accent" }],
      }).ok,
    ).toBe(false);
    expect(
      parseBridgeMessage({
        type: "taskBadges",
        badges: [{ key: "1:2", label: "x".repeat(61), tone: "accent" }],
      }).ok,
    ).toBe(false);
    expect(
      parseBridgeMessage({
        type: "taskBadges",
        badges: [{ key: "1:2", label: "a", remind: "x".repeat(41), tone: "accent" }],
      }).ok,
    ).toBe(false);
    expect(
      parseBridgeMessage({ type: "taskBadges", badges: [{ key: "1:2", label: "a", tone: "pink" }] })
        .ok,
    ).toBe(false);
    expect(
      parseBridgeMessage({ type: "scheduleItem", key: "3737771221:13", text: "Mua sữa" }).ok,
    ).toBe(true);
    expect(parseBridgeMessage({ type: "scheduleItem", key: "../x", text: "a" }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "showItem", key: "3737771221:13" })).toEqual({
      ok: true,
      message: { type: "showItem", key: "3737771221:13" },
    });
    expect(parseBridgeMessage({ type: "showItem", key: "../x" }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "showItem" }).ok).toBe(false);
  });

  it("takes Markdown commands and the locale, and refuses bad ones", () => {
    expect(
      parseBridgeMessage({ type: "command", command: { name: "insertMarkdown", markdown: "# a" } }),
    ).toEqual({
      ok: true,
      message: { type: "command", command: { name: "insertMarkdown", markdown: "# a" } },
    });
    expect(parseBridgeMessage({ type: "command", command: { name: "insertMarkdown" } }).ok).toBe(
      false,
    );
    expect(parseBridgeMessage({ type: "locale", lang: "vi" }).ok).toBe(true);
    expect(parseBridgeMessage({ type: "locale", lang: "fr" }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "getMarkdown" }).ok).toBe(true);
    expect(parseBridgeMessage({ type: "pickImage" }).ok).toBe(true);
    expect(parseBridgeMessage({ type: "pickImage", source: "camera" }).ok).toBe(true);
    expect(parseBridgeMessage({ type: "pickImage", source: "screen" }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "noteTitles", titles: ["a", "b"] }).ok).toBe(true);
    expect(parseBridgeMessage({ type: "noteTitles", titles: ["a", 3] }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "noteTitles", titles: ["x".repeat(201)] }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "noteTitles" }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "markdown", markdown: "x" }).ok).toBe(true);
    expect(parseBridgeMessage({ type: "markdown", markdown: 3 }).ok).toBe(false);
  });
});
