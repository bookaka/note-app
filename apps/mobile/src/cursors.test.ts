import { describe, expect, it } from "vitest";
import { parseBridgeMessage } from "@note/shared";
import { colorFor, CURSOR_TTL_MS, CursorBoard } from "./cursors";

describe("live cursors (P11)", () => {
  it("keeps one cursor per device, clears, expires and follows presence", () => {
    const b = new CursorBoard();
    expect(b.put({ from: "c1", userId: "u1", email: "lan@x.vn", cursor: "{}" }, 0)).toBe(true);
    expect(b.put({ from: "c1", userId: "u1", email: "lan@x.vn", cursor: "{}" }, 1)).toBe(false);
    b.put({ from: "c2", userId: "u2", email: "minh@x.vn", cursor: "{}" }, 0);
    expect(b.list().map((c) => c.name)).toEqual(["lan@x.vn", "minh@x.vn"]);
    expect(b.keepPresent(new Set(["u1"]))).toBe(true);
    expect(b.list().map((c) => c.id)).toEqual(["c1"]);
    expect(b.expire(CURSOR_TTL_MS + 2)).toBe(true);
    expect(b.list()).toEqual([]);
    b.put({ from: "c1", userId: "u1", email: "lan@x.vn", cursor: "{}" }, 0);
    expect(b.put({ from: "c1", userId: "u1", email: "", cursor: "" }, 0)).toBe(true);
    expect(b.list()).toEqual([]);
  });

  it("gives a person the same valid colour everywhere", () => {
    expect(colorFor("abc")).toBe(colorFor("abc"));
    expect(colorFor("abc")).toMatch(/^#[0-9a-f]{6}$/);
    const b = new CursorBoard();
    b.put({ from: "c1", userId: "u1", email: "lan@x.vn", cursor: '{"a":1}' }, 0);
    const parsed = parseBridgeMessage({ type: "cursors", cursors: b.list() });
    expect(parsed.ok).toBe(true);
  });

  it("refuses malformed cursor messages", () => {
    expect(parseBridgeMessage({ type: "cursor", cursor: "x".repeat(401) }).ok).toBe(false);
    expect(parseBridgeMessage({ type: "cursor", cursor: null }).ok).toBe(true);
    expect(
      parseBridgeMessage({
        type: "cursors",
        cursors: [{ id: "c", name: "n", color: "red;background:url(x)", cursor: "" }],
      }).ok,
    ).toBe(false);
  });
});
