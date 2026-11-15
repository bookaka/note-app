import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { en } from "./en";
import { formatRelativeDate, resolveLanguage, translate } from "./index";
import { vi } from "./vi";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("catalogs", () => {
  it("have the same keys, the same placeholders and no empty value", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(vi).sort());
    for (const key of Object.keys(vi) as (keyof typeof vi)[]) {
      expect(placeholders(en[key]), key).toEqual(placeholders(vi[key]));
      expect(vi[key].trim(), key).not.toBe("");
      expect(en[key].trim(), key).not.toBe("");
    }
  });
});

describe("resolveLanguage", () => {
  it("follows the phone unless a language was chosen", () => {
    expect(resolveLanguage(null, ["vi-VN"])).toBe("vi");
    expect(resolveLanguage("system", ["en-US"])).toBe("en");
    expect(resolveLanguage("system", [])).toBe("en");
    expect(resolveLanguage("en", ["vi-VN"])).toBe("en");
    expect(resolveLanguage("vi", ["en-US"])).toBe("vi");
  });
});

describe("translate", () => {
  it("fills placeholders", () => {
    expect(translate("vi", "daysLeft", { count: 3 })).toContain("3");
    expect(translate("en", "noteCount", { count: 12 })).toContain("12");
    expect(translate("en", "confirmDeleteFolder", { name: "Work", count: 2 })).toContain("Work");
  });
});

describe("formatRelativeDate", () => {
  it("decides today and yesterday by the calendar day in the given time zone", () => {
    const updated = Date.UTC(2026, 10, 14, 18, 30); // 01:30 on the 15th in Vietnam
    const now = Date.UTC(2026, 10, 15, 3, 0);
    expect(formatRelativeDate("en", updated, now, "Asia/Ho_Chi_Minh")).toBe(en.today);
    expect(formatRelativeDate("en", updated, now, "UTC")).toBe(en.yesterday);
    expect(formatRelativeDate("vi", updated, now, "Asia/Ho_Chi_Minh")).toBe(vi.today);
  });
  const now = new Date(2026, 10, 14, 15, 0).getTime();
  it("says today and yesterday, then a short date", () => {
    expect(formatRelativeDate("vi", new Date(2026, 10, 14, 9, 0).getTime(), now)).toBe(vi.today);
    expect(formatRelativeDate("en", new Date(2026, 10, 13, 23, 0).getTime(), now)).toBe(
      en.yesterday,
    );
    const older = formatRelativeDate("en", new Date(2026, 9, 2).getTime(), now);
    expect(older).not.toBe(en.today);
    expect(older).toMatch(/2/);
  });
});

// Every text a screen shows must come from the catalogs.
describe("screens", () => {
  const appDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "app");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : p.endsWith(".tsx") ? [p] : [];
    });
  it("contain no hard-coded text between tags", () => {
    expect(files(appDir).length).toBeGreaterThan(4);
    for (const file of files(appDir)) {
      const src = readFileSync(file, "utf8");
      // Text after a closing ">" of a tag (not "=>"), before the next tag, that is not code.
      const hit = src.match(/(?<![=-])>\s*[^<{}\s;()=][^<{}();=]*[A-Za-zÀ-ỹ]{3,}[^<{}();=]*</);
      expect(hit?.[0], file).toBeUndefined();
    }
  });
});
