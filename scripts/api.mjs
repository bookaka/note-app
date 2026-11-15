// Cross-platform runner for the Go API commands (there is no `make` on the Windows dev PC).
// Usage: node scripts/api.mjs <fmt-check|vet|test|test-int|versions|up|down>
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const apiDir = join(root, "apps", "api");

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, capture?: boolean }} [options]
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? apiDir,
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) {
    console.error(`${command}: ${result.error.message}`);
    return { status: 127, stdout: "", stderr: "" };
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** @type {Record<string, () => number>} */
const commands = {
  "fmt-check": () => {
    const result = run("gofmt", ["-l", "."], { capture: true });
    if (result.status !== 0) return result.status;
    const files = result.stdout.split(/\r?\n/).filter(Boolean);
    if (files.length > 0) {
      console.error(`gofmt: these files need formatting:\n${files.join("\n")}`);
      return 1;
    }
    console.log("gofmt: clean");
    return 0;
  },
  vet: () => run("go", ["vet", "./..."]).status,
  test: () => run("go", ["test", "./..."]).status,
  "test-int": () => run("go", ["test", "-tags", "integration", "./..."]).status,
  versions: () => {
    let failed = 0;
    /** @type {[string, string[]][]} */
    const probes = [
      ["go", ["version"]],
      ["docker", ["--version"]],
    ];
    for (const [command, args] of probes) {
      const result = run(command, args, { capture: true });
      if (result.status === 0) console.log(result.stdout.trim());
      else {
        console.error(`${command}: not available`);
        failed = 1;
      }
    }
    return failed;
  },
  up: () => run("docker", ["compose", "up", "--build", "-d"]).status,
  down: () => run("docker", ["compose", "down"]).status,
};

const name = process.argv[2];
const command = name ? commands[name] : undefined;
if (!command) {
  console.error(`usage: node scripts/api.mjs <${Object.keys(commands).join("|")}>`);
  process.exit(2);
}
process.exit(command());
