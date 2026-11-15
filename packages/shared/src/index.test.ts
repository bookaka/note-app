import { describe, expect, it } from "vitest";
import { SPIKE_SCHEMA_VERSION } from "./index";

describe("shared package", () => {
  it("exposes a provisional spike schema version", () => {
    expect(SPIKE_SCHEMA_VERSION).toBe(0);
  });
});
