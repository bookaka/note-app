import { describe, expect, it } from "vitest";
import { fixVietnamese, fixWord } from "./vi-fix";

describe("fixVietnamese", () => {
  it("puts back marks ML Kit swapped for a stray letter", () => {
    expect(fixVietnamese("mua glo và trlng gà")).toBe("mua gạo và trứng gà");
    expect(fixVietnamese("hlp nhm lúc 9")).toBe("họp nhóm lúc 9");
  });

  it("writes a price's đ", () => {
    expect(fixVietnamese("Bánh mì thịt nướng 25.000d")).toBe("Bánh mì thịt nướng 25.000đ");
    expect(fixVietnamese("Cà phê 58.000 d")).toBe("Cà phê 58.000đ");
  });

  it("leaves real Vietnamese, English, numbers and codes alone", () => {
    for (const t of [
      "Danh sách mua sắm",
      "Review the Q3 roadmap và gửi feedback",
      "Gửi invoice cho khách hàng ABC QX7R2L",
      "Hỗ trợ tiếng Việt, please reply ok",
      "Deadline: 15/12/2026",
    ]) {
      expect(fixVietnamese(t)).toBe(t);
    }
  });

  it("never touches a text that is not Vietnamese", () => {
    const t = "buy milk and eggs, call Lan about the invoice\nTotal 65.000d x5d";
    expect(fixVietnamese(t)).toBe(t);
  });

  it("keeps a word when two syllables are equally close", () => {
    expect(fixWord("Đlt")).toBe("Đlt");
  });

  it("keeps the capitals of the word", () => {
    expect(fixWord("GLO")).toBe("GẠO");
  });
});

describe("fixTones", () => {
  it("picks the tone by the words around it", () => {
    expect(fixVietnamese("Danh sách mua săm")).toBe("Danh sách mua sắm");
  });

  it("does not change correct everyday text", () => {
    for (const t of [
      "mua gạo và trứng gà",
      "gọi điện cho chị Hương",
      "Uống thuốc sau bữa ăn, ngày hai lần",
      "Kiêng đồ cay và rượu bia",
      "Việc cần làm hôm nay",
    ]) {
      expect(fixVietnamese(t)).toBe(t);
    }
  });
});
