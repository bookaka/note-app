/**
 * The store with a lot of data: 3000 notes in 30 folders and 3000 tasks. These are not benchmarks, only
 * a net under the screens' reads: each stays within a budget a phone's slowest realistic day would
 * still meet with ten times to spare on this machine, so a read that became quadratic would fail here.
 */
import { describe, expect, it } from "vitest";
import { LocalStore } from "./index";
import { openNodeDb } from "./node-db";

const NOTES = 3000;
const TASKS = 3000;

function seeded(): LocalStore {
  const store = new LocalStore(openNodeDb());
  const folders = Array.from({ length: 30 }, (_, i) => store.createFolder(`Folder ${i}`, null).id);
  const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
  for (let i = 0; i < NOTES; i++) {
    store.createNote({
      folderId: i % 4 === 0 ? null : folders[i % folders.length]!,
      title: `Note ${i} ${words[i % words.length]} ${words[(i * 3) % words.length]}`,
      tags: i % 10 === 0 ? ["work"] : [],
    });
  }
  for (let i = 0; i < TASKS; i++) {
    store.createTask({
      title: `Task ${i} ${words[i % words.length]}`,
      day: i % 3 === 0 ? "2026-11-26" : i % 3 === 1 ? "2026-11-27" : null,
      list: i % 5 === 0 ? "work" : "",
    });
  }
  return store;
}

function ms<T>(fn: () => T): { value: T; took: number } {
  const t0 = performance.now();
  const value = fn();
  return { value, took: performance.now() - t0 };
}

describe("a store with thousands of notes and tasks", () => {
  const store = seeded();

  it("lists, searches and reads trees within budget", () => {
    const budgets: [string, () => unknown, number][] = [
      ["recent notes", () => store.recentNotes(30), 300],
      ["all notes", () => store.listNotes({ kind: "all" }), 1500],
      ["a folder", () => store.listNotes({ kind: "folder", id: store.folderTree()[3]!.id }), 500],
      ["a tag", () => store.listNotes({ kind: "tag", tag: "work" }), 500],
      ["the folder tree", () => store.folderTree(), 300],
      ["all tags", () => store.listTags(), 300],
      ["search, one word", () => store.search("delta"), 800],
      ["search, two words", () => store.search("note alpha"), 800],
      ["every task", () => store.listTasks(), 1000],
    ];
    const report: string[] = [];
    for (const [name, fn, budget] of budgets) {
      const { value, took } = ms(fn);
      report.push(`${name}: ${took.toFixed(0)} ms`);
      expect(value, name).toBeDefined();
      expect(took, `${name} took ${took.toFixed(0)} ms, budget ${budget} ms`).toBeLessThan(budget);
    }
    console.log(report.join(" · "));
  });

  it("finds the right notes among thousands", () => {
    expect(store.search("delta").length).toBeGreaterThan(100);
    expect(store.search("Note 2999").length).toBeGreaterThan(0);
    expect(store.listNotes({ kind: "tag", tag: "work" }).length).toBe(NOTES / 10);
  });

  it("deletes and restores many notes at once, and a missing one does not stop the rest", () => {
    const ids = store
      .listNotes({ kind: "all" })
      .slice(0, 5)
      .map((n) => n.id);
    store.deleteNotes([...ids, "00000000-0000-4000-8000-000000000000"]);
    const live = new Set(store.listNotes({ kind: "all" }).map((n) => n.id));
    expect(ids.some((id) => live.has(id))).toBe(false);
    store.restoreNotes(ids);
    const back = new Set(store.listNotes({ kind: "all" }).map((n) => n.id));
    expect(ids.every((id) => back.has(id))).toBe(true);
  });

  it("writes stay quick: a note, a task, a rename", () => {
    const note = ms(() => store.createNote({ title: "One more" }));
    const task = ms(() => store.createTask({ title: "One more task" }));
    const rename = ms(() => store.updateNote(note.value.id, { title: "Renamed" }));
    for (const [name, took] of [
      ["new note", note.took],
      ["new task", task.took],
      ["rename", rename.took],
    ] as const) {
      expect(took, `${name} took ${took.toFixed(0)} ms`).toBeLessThan(200);
    }
  });
});
