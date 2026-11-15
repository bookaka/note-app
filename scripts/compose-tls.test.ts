import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const compose = readFileSync(join(root, "apps", "api", "docker-compose.yml"), "utf8");
const caddyfile = readFileSync(join(root, "apps", "api", "deploy", "caddy", "Caddyfile"), "utf8");

// One service block of the compose file: the lines after "  <name>:" up to the next key at the
// same or a lower indent.
function service(name: string): string {
  const lines = compose.split(/\r?\n/);
  const from = lines.findIndex((l) => l === `  ${name}:`);
  if (from < 0) return "";
  const out: string[] = [];
  for (const line of lines.slice(from + 1)) {
    if (/^ {0,2}\S/.test(line)) break;
    out.push(line);
  }
  return out.join("\n");
}

// Static checks of the TLS profile; scripts/check-tls.mjs proves it against running containers.
describe("compose tls profile", () => {
  it("runs the proxied api and Caddy only in the tls profile", () => {
    expect(service("api-tls")).toMatch(/profiles: \[tls\]/);
    expect(service("caddy")).toMatch(/profiles: \[tls\]/);
    expect(service("api")).not.toMatch(/profiles:/);
  });

  it("publishes nothing for the proxied api and only localhost ports for Caddy", () => {
    expect(service("api-tls")).not.toMatch(/ports:/);
    const caddy = service("caddy");
    expect(caddy).toContain('"127.0.0.1:8443:8443"');
    expect(caddy).toContain('"127.0.0.1:8081:8081"');
    for (const line of compose.split("\n").filter((l) => /^\s+- "[^"]*:\d+"$/.test(l.trimEnd()))) {
      expect(line, "every published port is bound to 127.0.0.1").toMatch(/"127\.0\.0\.1:/);
    }
  });

  it("keeps only the one capability Caddy needs", () => {
    const caddy = service("caddy");
    expect(caddy).toMatch(/cap_drop: \[ALL\]/);
    expect(caddy).toMatch(/cap_add: \[NET_BIND_SERVICE\]/);
    expect(caddy).toMatch(/no-new-privileges:true/);
  });

  it("serves HTTPS with Caddy's own CA and redirects plain HTTP", () => {
    expect(caddyfile).toMatch(/tls internal/);
    expect(caddyfile).toMatch(/redir https:\/\/localhost:8443\{uri\} permanent/);
    expect(caddyfile).toMatch(/admin off/);
  });
});
