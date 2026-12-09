import { describe, expect, it } from "vitest";
import { insertMention, mentionCandidates, mentionQuery, mentionsIn } from "./comments";

const lan = { user_id: "u-lan", email: "lan.nguyen@cty.vn" };
const minh = { user_id: "u-minh", email: "minh@cty.vn" };

describe("mentions in comments (P11)", () => {
  it("finds the word typed after @", () => {
    expect(mentionQuery("Hẹn @la")).toBe("la");
    expect(mentionQuery("@")).toBe("");
    expect(mentionQuery("mail lan@cty")).toBeNull();
    expect(mentionQuery("@lan xong")).toBeNull();
  });

  it("offers matching people, not the author", () => {
    expect(mentionCandidates([lan, minh], "la", null)).toEqual([lan]);
    expect(mentionCandidates([lan, minh], "", "u-lan")).toEqual([minh]);
  });

  it("inserts a mention and keeps only mentions still in the text", () => {
    const text = insertMention("Nhờ @la", lan);
    expect(text).toBe("Nhờ @lan.nguyen ");
    expect(mentionsIn(text + "xem giúp", [lan, minh])).toEqual(["u-lan"]);
    expect(mentionsIn("Nhờ @lan.nguyenx", [lan])).toEqual([]);
    expect(mentionsIn("đã xoá tên", [lan])).toEqual([]);
  });
});
