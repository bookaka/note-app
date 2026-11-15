// Reads the final document states of simulated devices (written by the Go convergence tests in
// apps/api/internal/e2e) with real JS Yjs and the editor schema, and checks that every device has the
// same ProseMirror document and that each expected marker appears exactly once (P3a-api T25).
// Usage: tsx compare-states.ts <json file> ...
// Each file: {"states": ["<base64 Yjs update>", ...], "markers": ["[A1]", ...]}
import { readFileSync } from "node:fs";
import { yDocToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { base64ToBytes, DOC_FRAGMENT_NAME } from "@note/shared";

interface Case {
  states: string[];
  markers: string[];
}

function textOf(node: unknown): string {
  if (node === null || typeof node !== "object") return "";
  const n = node as { text?: string; content?: unknown[] };
  return (n.text ?? "") + (n.content ?? []).map(textOf).join("");
}

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: compare-states.ts <json file> ...");
  process.exit(2);
}

let failures = 0;
for (const file of files) {
  const c = JSON.parse(readFileSync(file, "utf8")) as Case;
  const docs = c.states.map((s) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, base64ToBytes(s));
    return JSON.stringify(yDocToProsemirrorJSON(doc, DOC_FRAGMENT_NAME));
  });
  const first = docs[0] ?? "";
  docs.forEach((d, i) => {
    if (d !== first) {
      failures++;
      console.log(`FAIL ${file}: device ${i} differs from device 0`);
    }
  });
  const text = textOf(JSON.parse(first));
  for (const m of c.markers) {
    const count = text.split(m).length - 1;
    if (count !== 1) {
      failures++;
      console.log(`FAIL ${file}: marker ${m} appears ${count} times`);
    }
  }
  if (failures === 0)
    console.log(`ok   ${file} (${docs.length} devices, ${c.markers.length} markers)`);
}
console.log(failures === 0 ? "ALL OK" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
