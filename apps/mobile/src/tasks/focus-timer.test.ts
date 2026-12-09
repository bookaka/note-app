import { describe, expect, it } from "vitest";
import { clock, secondsLeft } from "./focus-timer";

describe("focus timer", () => {
  it("counts whole seconds up to the end and stops at 0", () => {
    expect(secondsLeft(10_000, 8_500)).toBe(2);
    expect(secondsLeft(10_000, 10_000)).toBe(0);
    expect(secondsLeft(10_000, 12_000)).toBe(0);
  });
  it("shows minutes and seconds", () => {
    expect(clock(1500)).toBe("25:00");
    expect(clock(247)).toBe("04:07");
    expect(clock(-3)).toBe("00:00");
    expect(clock(3600)).toBe("60:00");
  });
});
