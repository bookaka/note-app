import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as Record<string, never>;

it("EAS Build installs with the pnpm version of the repository", () => {
  const eas = read("./eas.json") as unknown as { build: { base: { pnpm: string } } };
  const root = read("../../package.json") as unknown as { packageManager: string };
  expect(`pnpm@${eas.build.base.pnpm}`).toBe(root.packageManager);
});
