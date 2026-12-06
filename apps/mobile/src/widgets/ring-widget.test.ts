import { describe, expect, it } from "vitest";
import { ringSvg } from "./ring-widget";

describe("the ring widget's picture", () => {
  it("draws only the track when nothing is done", () => {
    expect(ringSvg(0, 5).match(/<circle/g)).toHaveLength(1);
    expect(ringSvg(0, 0).match(/<circle/g)).toHaveLength(1);
  });
  it("draws the pink arc, a full one when everything is done", () => {
    const part = ringSvg(1, 4);
    expect(part).toContain("#ff5c93");
    const full = ringSvg(4, 4);
    const offset = (s: string) => Number(/stroke-dashoffset="([\d.]+)"/.exec(s)![1]);
    expect(offset(full)).toBe(0);
    expect(offset(part)).toBeGreaterThan(offset(full));
    // more done than the total never overshoots
    expect(offset(ringSvg(9, 4))).toBe(0);
  });
});
