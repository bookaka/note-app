import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** The pages Google Play asks the listing to link to: they must exist, be built, and say the true things. */
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p: string[]) => readFileSync(join(root, ...p), "utf8");

describe("store pages", () => {
  const privacy = read("apps", "web", "public", "privacy.html");
  const erase = read("apps", "web", "public", "delete-account.html");
  it("are copied into the web build", () => {
    const build = read("scripts", "build-web.mjs");
    expect(build).toContain('"privacy.html"');
    expect(build).toContain('"delete-account.html"');
  });
  it("the privacy policy names what leaves the server and how to delete", () => {
    for (const word of [
      "Gemini",
      "Cloudflare R2",
      "Delete account",
      "delete-account.html",
      "30 days",
    ]) {
      expect(privacy).toContain(word);
    }
    expect(privacy).not.toMatch(/analytics (SDK|tool)s? (is|are) used/i);
  });
  it("the deletion page says how to delete in the app and without signing in", () => {
    expect(erase).toContain("Delete account");
    expect(erase).toContain("mailto:");
  });
  it("both languages are on both pages", () => {
    for (const page of [privacy, erase]) expect(page).toContain('id="vi"');
  });
});
