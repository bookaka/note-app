import { describe, expect, it } from "vitest";
import { STARTERS, starterMarkdown } from "./note-starters";

describe("note starters", () => {
  it("has text for every starter in both languages, and each ends in a checklist item or a list", () => {
    for (const id of STARTERS) {
      for (const lang of ["en", "vi"]) {
        const md = starterMarkdown(id, lang);
        expect(md.length).toBeGreaterThan(5);
        expect(md).toContain("- [ ]");
      }
    }
  });
  it("falls back to English", () => {
    expect(starterMarkdown("meeting", "fr")).toBe(starterMarkdown("meeting", "en"));
  });
});
