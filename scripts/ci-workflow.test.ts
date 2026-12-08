import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const workflowPath = join(root, ".github", "workflows", "ci.yml");

describe("CI workflow", () => {
  it("exists", () => {
    expect(existsSync(workflowPath)).toBe(true);
  });

  it("only runs pnpm scripts that exist in package.json", () => {
    const workflow = readFileSync(workflowPath, "utf8");
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    const used = [...workflow.matchAll(/run:\s*pnpm\s+(?!install)([a-z0-9:-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    for (const name of used) {
      expect(Object.keys(pkg.scripts), `script "${name}" used in CI`).toContain(name);
    }
  });

  it("runs lint, typecheck, test and the secret scan", () => {
    const workflow = readFileSync(workflowPath, "utf8");
    for (const name of ["lint", "typecheck", "test", "secret-scan"]) {
      expect(workflow).toMatch(new RegExp(`run:\\s*pnpm\\s+${name}\\b`));
    }
  });
});

describe("CI workflow, Go API job", () => {
  const workflow = () => readFileSync(workflowPath, "utf8");

  it("has a job for the Go API with a Postgres service", () => {
    expect(workflow()).toMatch(/^ {2}api:/m);
    expect(workflow()).toMatch(/image:\s*(?:pgvector\/pgvector:pg|postgres:)17/);
  });

  it("sets up Go from the module file and runs format, vet, tests and the race detector", () => {
    const text = workflow();
    expect(text).toMatch(/go-version-file:\s*apps\/api\/go\.mod/);
    for (const name of ["api:fmt-check", "api:vet", "api:test", "api:test-int"]) {
      expect(text).toMatch(new RegExp(String.raw`run:\s*pnpm\s+${name}\b`));
    }
    expect(text).toMatch(/go test -race -tags integration/);
  });

  it("scans the Go API for known vulnerabilities with a pinned govulncheck", () => {
    expect(workflow()).toMatch(/govulncheck@v\d+\.\d+\.\d+ \.\/\.\.\./);
  });

  it("gives the integration tests an admin URL without putting a password in the file", () => {
    const text = workflow();
    expect(text).toMatch(/TEST_DATABASE_ADMIN_URL:/);
    expect(text).not.toMatch(/password\s*[:=]/i);
  });
});
