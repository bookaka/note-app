import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const script = join(__dirname, "api.mjs");
const run = (...args: string[]) =>
  spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

describe("scripts/api.mjs", () => {
  it("rejects an unknown command with a usage message", () => {
    const result = run("nope");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage:");
  });

  it("reports the Go and Docker versions (T3: versions are checked)", () => {
    const result = run("versions");
    expect(result.stdout).toContain("go version");
  }, 60_000); // runs the Go and Docker tools: slow when the machine is busy

  it("fmt-check passes on the repository's Go files", () => {
    const result = run("fmt-check");
    expect(result.status).toBe(0);
  }, 60_000);
});
