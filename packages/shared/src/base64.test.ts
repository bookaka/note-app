import { describe, expect, it } from "vitest";
import { base64ToBytes, bytesToBase64 } from "./base64";

describe("base64 helpers", () => {
  it("matches Node's Buffer encoding for many lengths", () => {
    for (let length = 0; length < 70; length += 1) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 37 + length) % 256);
      const expected = Buffer.from(bytes).toString("base64");
      expect(bytesToBase64(bytes)).toBe(expected);
      expect([...base64ToBytes(expected)]).toEqual([...bytes]);
    }
  });

  it("round-trips all byte values", () => {
    const bytes = new Uint8Array(256).map((_, i) => i);
    expect([...base64ToBytes(bytesToBase64(bytes))]).toEqual([...bytes]);
  });

  it("round-trips a large buffer", () => {
    const bytes = new Uint8Array(300_000).map((_, i) => (i * 31) % 256);
    expect(base64ToBytes(bytesToBase64(bytes)).length).toBe(bytes.length);
  });

  it("throws on invalid base64", () => {
    expect(() => base64ToBytes("not base64!!")).toThrow();
    expect(() => base64ToBytes("abc")).toThrow();
  });
});
