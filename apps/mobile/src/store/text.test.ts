import { describe, expect, it } from "vitest";
import {
  InvalidNameError,
  InvalidTagError,
  InvalidTitleError,
  cleanName,
  cleanTags,
  cleanTitle,
  compareNames,
  fold,
  searchTokens,
} from "./text";

describe("fold", () => {
  it("removes Vietnamese diacritics and case", () => {
    expect(fold("Kế hoạch HỌP")).toBe("ke hoach hop");
    expect(fold("Đà Nẵng")).toBe("da nang");
  });

  it("treats NFD input like NFC", () => {
    const nfd = "Kế hoạch".normalize("NFD");
    expect(nfd).not.toBe("Kế hoạch");
    expect(fold(nfd)).toBe(fold("Kế hoạch"));
  });

  it("collapses whitespace", () => {
    expect(fold("  a \n\t b  ")).toBe("a b");
  });
});

describe("searchTokens", () => {
  it("keeps only folded words, so query syntax is plain text", () => {
    expect(searchTokens(`"ke* (hop) -AND NEAR '`)).toEqual(["ke", "hop", "and", "near"]);
    expect(searchTokens("   ")).toEqual([]);
    expect(searchTokens("Họp 2026")).toEqual(["hop", "2026"]);
  });
});

describe("cleanName", () => {
  it("keeps unusual characters and trims", () => {
    expect(cleanName("  A/B   🎉 ")).toBe("A/B 🎉");
  });

  it("accepts 200 characters and refuses 201 or blank", () => {
    expect(cleanName("x".repeat(200))).toHaveLength(200);
    expect(() => cleanName("x".repeat(201))).toThrow(InvalidNameError);
    expect(() => cleanName("   ")).toThrow(InvalidNameError);
  });

  it("counts characters, not UTF-16 units", () => {
    expect(cleanName("🎉".repeat(200))).toBe("🎉".repeat(200));
  });
});

describe("cleanTags", () => {
  it("lowers case and de-duplicates by folded form", () => {
    expect(cleanTags(["Họp", "họp ", "HOP"])).toEqual(["họp"]);
    expect(cleanTags(["", "  ", "a"])).toEqual(["a"]);
  });

  it("refuses more than 50 tags or a tag over 64 characters", () => {
    const fifty = Array.from({ length: 50 }, (_, i) => `t${i}`);
    expect(cleanTags(fifty)).toHaveLength(50);
    expect(() => cleanTags([...fifty, "t50"])).toThrow(InvalidTagError);
    expect(cleanTags(["x".repeat(64)])).toHaveLength(1);
    expect(() => cleanTags(["x".repeat(65)])).toThrow(InvalidTagError);
  });
});

describe("cleanTitle", () => {
  it("accepts 500 characters and refuses 501", () => {
    expect(cleanTitle("t".repeat(500))).toHaveLength(500);
    expect(() => cleanTitle("t".repeat(501))).toThrow(InvalidTitleError);
    expect(cleanTitle("Kế".normalize("NFD"))).toBe("Kế");
  });
});

describe("compareNames", () => {
  it("sorts in Vietnamese order with numbers by value", () => {
    expect(["b", "Ă", "a", "Â", "đ", "d"].sort(compareNames)).toEqual([
      "a",
      "Ă",
      "Â",
      "b",
      "d",
      "đ",
    ]);
    expect(["Mục 10", "Mục 2"].sort(compareNames)).toEqual(["Mục 2", "Mục 10"]);
  });
});
