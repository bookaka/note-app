// Minimal local secret scan (P1 spike).
//
// LIMITATION (risk RI7): this is a small pattern scan, not a real secret scanner. It will miss
// many real secrets. It exists so CI has a working check from day one; replace it with a
// maintained scanner in phase P3a.
//
// It never prints a matched value: only "file:line rule".
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".expo",
  "android",
  "ios",
  "coverage",
]);
const IGNORED_FILES = new Set(["pnpm-lock.yaml"]);
const MAX_BYTES = 1024 * 1024;

/** @type {{ name: string, regex: RegExp }[]} */
const RULES = [
  {
    name: "private-key-block",
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
  },
  { name: "aws-access-key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "github-token", regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: "slack-token", regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "api-style-secret-key", regex: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  {
    name: "assigned-secret",
    regex: /\b(?:api[_-]?key|secret|token|password)\b\s*(?::=|=|:)\s*["'][A-Za-z0-9/+_-]{16,}["']/i,
  },
];

/**
 * True for .env, .env.local, .env.production ... but not .env.example.
 * @param {string} name
 * @returns {boolean}
 */
function isForbiddenEnvFile(name) {
  return (name === ".env" || name.startsWith(".env.")) && name !== ".env.example";
}

/**
 * True when git ignores the file (it cannot be committed by accident). Outside a git work tree, or
 * without git, nothing counts as ignored. The file itself is never read.
 * @param {string} full
 * @returns {boolean}
 */
function ignoredByGit(full) {
  const r = spawnSync("git", ["check-ignore", "-q", "--", full], { cwd: join(full, "..") });
  return !r.error && r.status === 0;
}

/**
 * @param {Buffer} buffer
 * @returns {boolean}
 */
function looksBinary(buffer) {
  return buffer.subarray(0, 8000).includes(0);
}

/**
 * Scan a directory tree.
 * @param {string} root
 * @returns {string[]} findings, formatted "relative/path:line rule" (never the secret value)
 */
export function scanTree(root) {
  /** @type {string[]} */
  const findings = [];

  /** @param {string} dir */
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = relative(root, full).split("\\").join("/");
      if (isForbiddenEnvFile(entry.name)) {
        // A git-ignored local env file (for example apps/api/.env made by `pnpm api:up`) is allowed:
        // the scan exists to keep secrets out of commits. Any other env file is a finding.
        if (!ignoredByGit(full)) findings.push(`${rel}:1 forbidden-env-file`);
        continue;
      }
      if (IGNORED_FILES.has(entry.name)) continue;
      if (statSync(full).size > MAX_BYTES) continue;
      const buffer = readFileSync(full);
      if (looksBinary(buffer)) continue;
      const lines = buffer.toString("utf8").split(/\r?\n/);
      lines.forEach((line, index) => {
        for (const rule of RULES) {
          if (rule.regex.test(line)) {
            findings.push(`${rel}:${index + 1} ${rule.name}`);
            break;
          }
        }
      });
    }
  }

  if (!existsSync(root)) throw new Error(`secret-scan: path does not exist: ${basename(root)}`);
  walk(root);
  return findings;
}

// CLI: `node scripts/secret-scan.mjs [dir]` (default: current directory). Exit 1 on findings.
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const target = process.argv[2] ?? process.cwd();
  const findings = scanTree(target);
  if (findings.length > 0) {
    console.error("secret-scan: possible secrets found (values not shown):");
    for (const finding of findings) console.error(`  ${finding}`);
    process.exit(1);
  }
  console.log("secret-scan: no findings");
}
