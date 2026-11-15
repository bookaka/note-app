import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

// The shim is CommonJS (Metro loads it for the `isomorphic-webcrypto/src/react-native` request).
const require = createRequire(import.meta.url);
const webcrypto = require("./isomorphic-webcrypto.js") as {
  ensureSecure: () => void;
  subtle: unknown;
  getRandomValues: <T extends ArrayBufferView>(array: T) => T;
};

describe("isomorphic-webcrypto shim (what lib0 needs on React Native)", () => {
  it("has the three members lib0 uses", () => {
    expect(typeof webcrypto.ensureSecure).toBe("function");
    expect(typeof webcrypto.getRandomValues).toBe("function");
    expect("subtle" in webcrypto).toBe(true);
    expect(() => webcrypto.ensureSecure()).not.toThrow();
  });

  it("fills a typed array and returns the same array", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const array = new Uint32Array(8);
    const result = webcrypto.getRandomValues(array);
    expect(result).toBe(array);
    // Eight zero values in a row would mean nothing was filled in.
    expect(array.some((value) => value !== 0)).toBe(true);
    warn.mockRestore();
  });

  it("can be bound, as lib0 does (`getRandomValues.bind(module)`)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bound = webcrypto.getRandomValues.bind(webcrypto);
    expect(bound(new Uint8Array(4)).length).toBe(4);
    warn.mockRestore();
  });
});
