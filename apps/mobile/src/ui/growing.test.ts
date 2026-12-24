import { describe, expect, it } from "vitest";
import { nearEnd } from "./growing";

describe("nearEnd", () => {
  it("asks for more rows two screens before the end, and not earlier", () => {
    expect(nearEnd({ offset: 0, screen: 800, content: 4000 })).toBe(false);
    expect(nearEnd({ offset: 1700, screen: 800, content: 4000 })).toBe(true);
    expect(nearEnd({ offset: 0, screen: 800, content: 700 })).toBe(true); // shorter than the screen
  });
});
