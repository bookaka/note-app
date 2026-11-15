import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { DOC_FRAGMENT_NAME, base64ToBytes } from "@note/shared";
import { plainText } from "../note-text";
import { FIXTURE_DIR } from "../yjs-fixtures/paths";
import { appendBody, compactBody, loadBody } from "./bodies";
import { createNote, getNote } from "./notes";
import { search } from "./search";
import { faultyDb, makeTestStoreContext, snapshot } from "./test-support";

function updates(name: string): Uint8Array[] {
  const f = JSON.parse(readFileSync(join(FIXTURE_DIR, `${name}.json`), "utf8")) as {
    updates: string[];
  };
  return f.updates.map(base64ToBytes);
}

function textOf(parts: Uint8Array[]): string {
  const doc = new Y.Doc();
  for (const p of parts) Y.applyUpdate(doc, p);
  return plainText(doc);
}

describe("bodies", () => {
  it("stores the bytes and loads them back in order", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, {});
    const us = updates("concurrent-same-paragraph");
    for (const u of us) appendBody(ctx, n.id, u, textOf([u]));
    expect(loadBody(ctx, n.id)).toEqual(us);
  });

  it("marks body rows pending and updates the note's updated_at", () => {
    let t = 1000;
    const ctx = makeTestStoreContext(() => t);
    const n = createNote(ctx, {});
    t = 2000;
    appendBody(ctx, n.id, updates("formatted-sample")[0] as Uint8Array, "x");
    expect(getNote(ctx, n.id)?.updatedAt).toBe(2000);
    expect(ctx.db.get<{ pending: number }>("SELECT pending FROM note_bodies")?.pending).toBe(1);
  });

  it("a 100,000-character body is stored and found quickly", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, {});
    const doc = new Y.Doc();
    const half = "lorem ipsum ".repeat(4200);
    doc.transact(() => {
      const p = new Y.XmlElement("paragraph");
      doc.getXmlFragment(DOC_FRAGMENT_NAME).insert(0, [p]);
      const t = new Y.XmlText();
      p.insert(0, [t]);
      t.insert(0, `${half}Thànhphốđặcbiệt ${half}`);
    });
    const text = plainText(doc);
    expect(text.length).toBeGreaterThan(100_000);
    const start = Date.now();
    appendBody(ctx, n.id, Y.encodeStateAsUpdate(doc), text);
    expect(textOf(loadBody(ctx, n.id))).toBe(text);
    expect(search(ctx, "thanhphodacbiet").map((h) => h.note.id)).toEqual([n.id]);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("a failure inside append leaves nothing behind", () => {
    for (let k = 1; k <= 6; k++) {
      const base = makeTestStoreContext();
      const n = createNote(base, { title: "t" });
      const before = snapshot(base.db);
      try {
        appendBody({ ...base, db: faultyDb(base.db, k) }, n.id, new Uint8Array([0, 0]), "new text");
      } catch (e) {
        expect((e as Error).message).toBe("injected fault");
        expect(snapshot(base.db), `fault at ${k}`).toBe(before);
      }
    }
  });

  it("keeps at most 100 rows and compacts without changing the text", () => {
    const ctx = makeTestStoreContext();
    const n = createNote(ctx, {});
    const us = updates("typing-history").slice(0, 150);
    let maxRows = 0;
    for (const u of us) {
      appendBody(ctx, n.id, u, "t");
      const rows = ctx.db.get<{ c: number }>("SELECT count(*) AS c FROM note_bodies")?.c ?? 0;
      maxRows = Math.max(maxRows, rows);
    }
    expect(maxRows).toBeLessThanOrEqual(101);
    compactBody(ctx, n.id);
    const rows = loadBody(ctx, n.id);
    expect(rows).toHaveLength(1);
    expect(textOf(rows)).toBe(textOf(us));
    expect(ctx.db.get<{ pending: number }>("SELECT pending FROM note_bodies")?.pending).toBe(1);
  });
});
