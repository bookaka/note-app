// Reads what the Go server library produced (merged update, re-encoded snapshot, diff) with real
// JS Yjs and compares the document with the fixture's expected ProseMirror JSON (P3a-api S1).
// Usage: tsx verify-go-output.ts <dir with Go output json files> <dir with fixture json files>
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { yDocToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { base64ToBytes, DOC_FRAGMENT_NAME } from "@note/shared";

const [goDir, fixtureDir] = process.argv.slice(2);
if (!goDir || !fixtureDir) {
  console.error("usage: verify-go-output.ts <go output dir> <fixture dir>");
  process.exit(2);
}

interface GoOutput {
  merged: string;
  snapshot: string;
  base?: string;
  diff?: string;
}

function toJson(update: string, ...before: string[]): unknown {
  const doc = new Y.Doc();
  for (const u of before) Y.applyUpdate(doc, base64ToBytes(u));
  Y.applyUpdate(doc, base64ToBytes(update));
  return yDocToProsemirrorJSON(doc, DOC_FRAGMENT_NAME);
}

let failures = 0;
for (const file of readdirSync(goDir).filter((f) => f.endsWith(".json"))) {
  const out = JSON.parse(readFileSync(join(goDir, file), "utf8")) as GoOutput;
  const fixture = JSON.parse(readFileSync(join(fixtureDir, file), "utf8")) as {
    expected: { prosemirror: unknown };
  };
  const expected = JSON.stringify(fixture.expected.prosemirror);
  const checks: [string, string][] = [
    ["merged", JSON.stringify(toJson(out.merged))],
    ["snapshot", JSON.stringify(toJson(out.snapshot))],
  ];
  if (out.base && out.diff) checks.push(["base+diff", JSON.stringify(toJson(out.diff, out.base))]);
  for (const [label, actual] of checks) {
    if (actual === expected) console.log(`ok   ${file} ${label}`);
    else {
      failures++;
      console.log(`FAIL ${file} ${label}`);
    }
  }
}
console.log(failures === 0 ? "ALL OK" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
