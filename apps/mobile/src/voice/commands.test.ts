import { describe, expect, it } from "vitest";
import { parseVoiceCommand } from "./commands";

describe("parseVoiceCommand", () => {
  it("creates a note, with or without a title, in both languages", () => {
    expect(parseVoiceCommand("Tạo ghi chú mới Họp nhóm thứ Hai")).toEqual({
      kind: "create",
      title: "Họp nhóm thứ Hai",
    });
    expect(parseVoiceCommand("tao ghi chu")).toEqual({ kind: "create", title: "" });
    expect(parseVoiceCommand("Ghi chú mới: mua sữa.")).toEqual({
      kind: "create",
      title: "mua sữa",
    });
    expect(parseVoiceCommand("New note shopping list")).toEqual({
      kind: "create",
      title: "shopping list",
    });
    expect(parseVoiceCommand("create a note")).toEqual({ kind: "create", title: "" });
  });

  it("finds notes", () => {
    expect(parseVoiceCommand("Tìm kiếm ngân sách")).toEqual({ kind: "find", query: "ngân sách" });
    expect(parseVoiceCommand("tìm hợp đồng")).toEqual({ kind: "find", query: "hợp đồng" });
    expect(parseVoiceCommand("Search for budget 2026")).toEqual({
      kind: "find",
      query: "budget 2026",
    });
    expect(parseVoiceCommand("find")).toBeNull();
  });

  it("reads a note aloud", () => {
    expect(parseVoiceCommand("Đọc ghi chú họp nhóm")).toEqual({ kind: "read", query: "họp nhóm" });
    expect(parseVoiceCommand("đọc to danh sách mua sắm")).toEqual({
      kind: "read",
      query: "danh sách mua sắm",
    });
    expect(parseVoiceCommand("Read the note shopping list")).toEqual({
      kind: "read",
      query: "shopping list",
    });
    expect(parseVoiceCommand("read")).toBeNull();
  });

  it("is not fooled by words that merely start like a command", () => {
    expect(parseVoiceCommand("timeline for the launch")).toBeNull();
    expect(parseVoiceCommand("ready to go")).toBeNull();
    expect(parseVoiceCommand("hello")).toBeNull();
    expect(parseVoiceCommand("   ")).toBeNull();
  });
});
