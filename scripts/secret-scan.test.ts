import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanTree } from "./secret-scan.mjs";

// Fake secrets are built from pieces so this test file does not trip the scan itself.
const fakeAwsKey = "AKI" + "A" + "ABCDEFGHIJKLMNOP";
const fakePrivateKeyHeader = "-----BEGIN " + "RSA PRIVATE KEY-----";
const fakeGenericSecret = 'api_key = "' + "abcd1234efgh5678ijkl" + '"';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "secret-scan-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("scanTree", () => {
  it("passes a clean tree", () => {
    writeFileSync(join(dir, "a.ts"), "export const x = 1;\n");
    expect(scanTree(dir)).toEqual([]);
  });

  it("flags a planted access key and does not print its value", () => {
    writeFileSync(join(dir, "a.ts"), `const k = "${fakeAwsKey}";\n`);
    const findings = scanTree(dir);
    expect(findings.length).toBe(1);
    expect(findings[0]).toContain("a.ts:1");
    expect(findings.join("\n")).not.toContain(fakeAwsKey);
  });

  it("flags a private key block", () => {
    writeFileSync(join(dir, "key.txt"), `${fakePrivateKeyHeader}\nabc\n`);
    expect(scanTree(dir).length).toBe(1);
  });

  it("flags a generic assigned secret", () => {
    writeFileSync(join(dir, "c.ts"), `${fakeGenericSecret}\n`);
    expect(scanTree(dir).length).toBe(1);
  });

  it("flags a stray .env file but allows .env.example", () => {
    writeFileSync(join(dir, ".env.example"), "DEV_SERVER_PORT=\n");
    expect(scanTree(dir)).toEqual([]);
    writeFileSync(join(dir, ".env"), "DEV_SERVER_PORT=1\n");
    const findings = scanTree(dir);
    expect(findings.length).toBe(1);
    expect(findings[0]).toContain(".env");
  });

  it("flags a .env.local file", () => {
    writeFileSync(join(dir, ".env.local"), "X=1\n");
    expect(scanTree(dir).length).toBe(1);
  });

  it("ignores node_modules", () => {
    mkdirSync(join(dir, "node_modules"));
    writeFileSync(join(dir, "node_modules", "dep.js"), `const k = "${fakeAwsKey}";\n`);
    expect(scanTree(dir)).toEqual([]);
  });
});

describe("scanTree, Go API files", () => {
  it("flags a secret assigned in Go with := or = inside apps/api", () => {
    mkdirSync(join(dir, "apps", "api"), { recursive: true });
    const long = "abcd1234" + "efgh5678ijkl";
    writeFileSync(join(dir, "apps", "api", "a.go"), `package x\nsecret := "${long}"\n`);
    writeFileSync(join(dir, "apps", "api", "b.go"), `package x\nvar password = "${long}"\n`);
    const findings = scanTree(dir);
    expect(findings.length).toBe(2);
    expect(findings.join("\n")).not.toContain(long);
  });

  it("flags a quoted password in a compose or workflow file", () => {
    mkdirSync(join(dir, "apps", "api"), { recursive: true });
    writeFileSync(
      join(dir, "apps", "api", "docker-compose.yml"),
      'environment:\n  password: "' + "abcd1234efgh5678ijkl" + '"\n',
    );
    expect(scanTree(dir).length).toBe(1);
  });

  it("does not flag the environment variable references used in compose", () => {
    mkdirSync(join(dir, "apps", "api"), { recursive: true });
    writeFileSync(
      join(dir, "apps", "api", "docker-compose.yml"),
      "environment:\n  POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set it}\n",
    );
    expect(scanTree(dir)).toEqual([]);
  });

  it("allows a git-ignored local env file and still flags one git would commit", () => {
    const git = (...args: string[]) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (git("init", "-q").status !== 0) return; // no git on this machine: nothing to check
    writeFileSync(join(dir, ".gitignore"), ".env\n");
    writeFileSync(join(dir, ".env"), "LOCAL_ONLY=1\n");
    expect(scanTree(dir)).toEqual([]);
    writeFileSync(join(dir, ".env.local"), "X=1\n");
    expect(scanTree(dir)).toEqual([".env.local:1 forbidden-env-file"]);
  });
});
