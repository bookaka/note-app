import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The production setup (deploy/production, docs/deploy-calmnote.md) cannot be started in the
 * checks, so these tests keep its safety rules from being lost by an edit: what is reachable from
 * outside, what is secret, and that every variable the files read is described.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p: string[]) => readFileSync(join(root, ...p), "utf8");
const compose = read("deploy", "production", "docker-compose.yml");
const envExample = read("deploy", "production", ".env.example");

/** The text of one service of the compose file. */
function service(name: string): string {
  const services = compose.slice(compose.indexOf("\nservices:"), compose.indexOf("\nnetworks:"));
  const parts = services.split(/\n {2}(?=[a-z][a-z-]*:\n)/);
  const part = parts.find((p) => p.startsWith(`${name}:`));
  if (!part) throw new Error(`no service ${name}`);
  // the comments above the next service belong to it, not to this one
  return part.replace(/^\s*#.*$/gm, "");
}

describe("production compose file", () => {
  it("publishes only Caddy's ports", () => {
    expect(service("caddy")).toMatch(/ports:\s*\n\s*- "80:80"\s*\n\s*- "443:443"/);
    expect(service("api")).not.toMatch(/^\s+ports:/m);
    expect(service("db")).not.toMatch(/^\s+ports:/m);
  });

  it("keeps the database on a network with no way out, away from the web", () => {
    expect(service("db")).toMatch(/networks:\s*\n\s*- backend\s*(\n|$)/);
    expect(service("db")).not.toContain("edge");
    expect(compose).toMatch(/backend:\s*\n\s*internal: true/);
  });

  it("locks the API down like the development stack", () => {
    const api = service("api");
    expect(api).toContain("read_only: true");
    expect(api).toContain("cap_drop: [ALL]");
    expect(api).toContain("no-new-privileges:true");
  });

  it("trusts exactly the address it gives Caddy", () => {
    expect(compose).toContain("ipv4_address: 172.30.88.10");
    expect(compose).toContain("TRUSTED_PROXIES: 172.30.88.10");
  });

  it("describes every variable it reads in .env.example", () => {
    const used = [...compose.matchAll(/\$\{([A-Z0-9_]+)/g)].map((m) => m[1]!);
    const missing = [...new Set(used)].filter((v) => !new RegExp(`^${v}=`, "m").test(envExample));
    expect(missing).toEqual([]);
  });

  it("demands the secrets instead of defaulting them", () => {
    expect(compose).toContain("${POSTGRES_PASSWORD:?");
    expect(compose).toContain("${JWT_SIGNING_KEY:?");
  });
});

describe(".env.example", () => {
  it("holds no secret value", () => {
    const secret =
      /^([A-Z0-9_]*(PASSWORD|SECRET|PRIVATE_KEY|ACCESS_KEY_ID|SIGNING_KEY)[A-Z0-9_]*)=(.+)$/gm;
    expect([...envExample.matchAll(secret)].map((m) => m[1])).toEqual([]);
  });
});

describe("Caddyfile", () => {
  const caddy = read("deploy", "production", "Caddyfile");
  it("serves the web and the API on their own names, over HTTPS only", () => {
    expect(caddy).toContain("{$WEB_HOST} {");
    expect(caddy).toContain("{$API_HOST} {");
    expect(caddy).toContain("reverse_proxy api:8080");
    expect(caddy).toContain("Strict-Transport-Security");
    expect(caddy).not.toMatch(/http:\/\//);
  });
});

describe("backup script", () => {
  const script = read("deploy", "production", "backup.sh");
  it("stops on any error and checks the dump before it goes up", () => {
    expect(script).toContain("set -euo pipefail");
    expect(script).toContain("pg_restore --list");
  });
  it("passes the keys in a file, never on a command line", () => {
    expect(script).toContain("--env-file");
    expect(script).not.toMatch(/-e RCLONE_CONFIG_R2_(ACCESS|SECRET)/);
  });
  it("refuses to keep less than a week", () => {
    expect(script).toContain("-ge 7");
  });
});

describe("check script", () => {
  const script = read("deploy", "production", "check.sh");
  it("watches memory, disk, health and the chat's use, and fails when something is wrong", () => {
    for (const word of ["MemPerc", "df --output", "Health.Status", "ai_usage", "exit 1"]) {
      expect(script).toContain(word);
    }
  });
  it("takes its limits and its webhook from .env, none of them written in", () => {
    expect(script).toContain("ALERT_WEBHOOK_URL");
    expect(script).not.toMatch(/https?:\/\/hooks\./);
  });
  it("has a systemd timer and service next to the backup's", () => {
    expect(read("deploy", "production", "systemd", "calmnote-check.service")).toContain(
      "/opt/calmnote/check.sh",
    );
    expect(read("deploy", "production", "systemd", "calmnote-check.timer")).toContain(
      "OnUnitActiveSec",
    );
  });
});

describe("release workflow", () => {
  const wf = read(".github", "workflows", "release.yml");
  it("runs on version tags and checks the code before it builds", () => {
    expect(wf).toMatch(/tags:\s*\["v\*"\]/);
    expect(wf.indexOf("pnpm lint")).toBeGreaterThan(-1);
    expect(wf.indexOf("pnpm lint")).toBeLessThan(wf.indexOf("docker/build-push-action"));
  });
  it("needs no secret of its own and asks for no more than it uses", () => {
    expect(wf).toContain("secrets.GITHUB_TOKEN");
    expect(wf).not.toMatch(/secrets\.(?!GITHUB_TOKEN)/);
    expect(wf).toContain("packages: write");
    expect(wf).toContain("contents: read");
  });
  it("makes the registry names lower case", () => {
    expect(wf).toContain("${GITHUB_REPOSITORY_OWNER,,}");
  });
});
