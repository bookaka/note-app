import { describe, expect, it } from "vitest";
import { MAX_SPLIT_TASKS, splitTasks } from "./split";

describe("splitTasks", () => {
  it("cuts at 'rồi', 'sau đó', semicolons and line breaks", () => {
    expect(splitTasks("gọi khách 9h rồi nộp báo cáo; mua sữa\nđón con")).toEqual([
      "gọi khách 9h",
      "nộp báo cáo",
      "mua sữa",
      "đón con",
    ]);
    expect(splitTasks("call Sam 9am then send the report")).toEqual([
      "call Sam 9am",
      "send the report",
    ]);
    expect(splitTasks("họp sáng sau đó ăn trưa")).toEqual(["họp sáng", "ăn trưa"]);
  });
  it("does not cut at a plain 'và' or 'and', nor inside a word", () => {
    expect(splitTasks("mua sữa và bánh")).toEqual(["mua sữa và bánh"]);
    expect(splitTasks("buy milk and eggs")).toEqual(["buy milk and eggs"]);
    expect(splitTasks("thenhead rồiX")).toEqual(["thenhead rồiX"]);
  });
  it("gives nothing for an empty line, and caps the count", () => {
    expect(splitTasks("  ")).toEqual([]);
    expect(splitTasks(Array.from({ length: 15 }, (_, i) => `việc ${i}`).join("; "))).toHaveLength(
      MAX_SPLIT_TASKS,
    );
  });
});
