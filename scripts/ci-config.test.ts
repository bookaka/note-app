import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// The browser in the image only fits its own Playwright version: with another one no test starts.
it("the browser tests on CI use the image of the installed Playwright version", () => {
  const pkg = JSON.parse(read("package.json")) as { devDependencies: Record<string, string> };
  const images = [...read(".github/workflows/ci.yml").matchAll(/playwright:v([\d.]+)-/g)];
  expect(images.length).toBeGreaterThan(0);
  for (const [, version] of images) expect(version).toBe(pkg.devDependencies["@playwright/test"]);
});
