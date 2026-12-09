import { describe, expect, it } from "vitest";
import { relatedHits, relatedQuestion, splitTagFilter, type RecallResult } from "./recall";

describe("related notes", () => {
  it("asks with the title and the start of the text, in one line, at most 400 characters", () => {
    expect(relatedQuestion(" Nha sĩ ", "Hẹn\nkhám  răng")).toBe("Nha sĩ. Hẹn khám răng");
    expect([...relatedQuestion("t", "x".repeat(900))]).toHaveLength(400);
  });
  it("leaves the note itself out of what it finds", () => {
    const hit = (id: string) => ({
      note_id: id,
      title: id,
      tags: [],
      updated_at: "2026-01-01T00:00:00Z",
      score: 1,
      similarity: 0.8,
      passages: [],
    });
    const r: RecallResult = { hits: [hit("a"), hit("b"), hit("c")], mode: "meaning", when: null };
    expect(relatedHits(r, "a").map((h) => h.note_id)).toEqual(["b", "c"]);
    expect(relatedHits(r, "a", 1).map((h) => h.note_id)).toEqual(["b"]);
    expect(relatedHits(null, "a")).toEqual([]);
  });
});

describe("splitTagFilter", () => {
  it("takes the first #tag out of the words and returns it lower-case", () => {
    expect(splitTagFilter("tiền thuê #Nhà tháng trước")).toEqual({
      text: "tiền thuê tháng trước",
      tag: "nhà",
    });
    expect(splitTagFilter("#nhà  tiền thuê")).toEqual({ text: "tiền thuê", tag: "nhà" });
  });
  it("uses the tag as the words when nothing else was typed", () => {
    expect(splitTagFilter("#nhà")).toEqual({ text: "nhà", tag: "nhà" });
  });
  it("leaves a question without a tag, and a # inside a word, alone", () => {
    expect(splitTagFilter("  hẹn nha sĩ ")).toEqual({ text: "hẹn nha sĩ" });
    expect(splitTagFilter("C# language")).toEqual({ text: "C# language" });
    expect(splitTagFilter("số #")).toEqual({ text: "số #" });
  });
  it("only the first tag filters; a second stays in the words", () => {
    expect(splitTagFilter("#a #b x")).toEqual({ text: "#b x", tag: "a" });
  });
});
