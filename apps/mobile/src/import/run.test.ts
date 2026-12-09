import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { LocalStore } from "../store";
import { openNodeDb } from "../store/node-db";
import { importFiles, type ImportFile } from "./run";
import { markdownBody } from "./markdown-body";

const store = () => new LocalStore(openNodeDb(), { now: () => Date.UTC(2026, 11, 9, 3) });
const file = (name: string, data: string | Uint8Array): ImportFile => ({
  name,
  text: async () => (typeof data === "string" ? data : new TextDecoder().decode(data)),
  bytes: async () => (typeof data === "string" ? strToU8(data) : data),
});

describe("markdown body", () => {
  it("keeps headings, lists and checkboxes and drops inline marks", () => {
    const b = markdownBody(
      "# Plan\n\nSome **bold** and [a link](https://x.io).\n\n- one\n- [x] two\n1. first",
    );
    expect(b.text).toContain("Some bold and a link (https://x.io).");
    expect(b.text).toContain("one");
    expect(b.text).toContain("first");
    expect(b.update.length).toBeGreaterThan(0);
  });
});

describe("import on the phone", () => {
  it("turns markdown files and a zip into notes in folders and counts what it skipped", async () => {
    const s = store();
    const zip = zipSync({
      "Work/Ideas.md": strToU8("# Ideas\n\n- a\n- b"),
      "Work/pic.png": new Uint8Array([1, 2, 3]),
    });
    const r = await importFiles(s, [
      file("Home.md", "hello"),
      file("takeout.zip", zip),
      file("x.bin", "z"),
    ]);
    expect(r.notes).toBe(2);
    expect(r.folders).toBe(1);
    expect(r.skipped).toBe(2);
    // the "# Ideas" heading only repeats the title, so it is not in the body
    const ideas = s.listAllNotes().find((n) => n.title === "Ideas")!;
    expect(s.loadBody(ideas.id).length).toBeGreaterThan(0);
    const titles = s
      .listAllNotes()
      .map((n) => n.title)
      .sort();
    expect(titles).toEqual(["Home", "Ideas"]);
  });

  it("reads a Todoist csv into tasks", async () => {
    const s = store();
    const csv =
      "TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE\ntask,Buy milk,,4,1,,,,,\n";
    const r = await importFiles(s, [file("Home.csv", csv)]);
    expect(r.tasks).toBe(1);
  });
});
