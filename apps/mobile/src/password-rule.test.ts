import { describe, expect, it } from "vitest";
import { newPasswordProblem } from "./password-rule";

describe("newPasswordProblem", () => {
  it("counts bytes and wants the same password twice", () => {
    expect(newPasswordProblem("a".repeat(11), "a".repeat(11))).toBe("passwordRule");
    expect(newPasswordProblem("a".repeat(12), "a".repeat(12))).toBeNull();
    expect(newPasswordProblem("a".repeat(72), "a".repeat(72))).toBeNull();
    expect(newPasswordProblem("a".repeat(73), "a".repeat(73))).toBe("passwordRule");
    // 4 Vietnamese letters of 3 bytes each are 12 bytes; 25 of them are 75 bytes.
    expect(newPasswordProblem("ệệệệ", "ệệệệ")).toBeNull();
    expect(newPasswordProblem("ệ".repeat(25), "ệ".repeat(25))).toBe("passwordRule");
    expect(newPasswordProblem("a long password", "a long passworD")).toBe("passwordsDiffer");
  });
});
