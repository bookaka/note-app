/**
 * "Import from other apps" on the phone: files the person exported from Google Keep, Evernote, Apple
 * Notes (through an exporter) and Todoist, or plain Markdown and text, become notes (with their
 * folders and tags) and tasks. A zip is opened here (Google Takeout); each file goes through the
 * converters in convert.ts. Nothing leaves the phone.
 */
import { strFromU8, unzipSync } from "fflate";
import type { FolderNode, LocalStore } from "../store";
import { convertExport, importKind, type ImportTask } from "./convert";
import { markdownBody } from "./markdown-body";

export interface ImportFile {
  name: string;
  text(): Promise<string>;
  bytes(): Promise<Uint8Array>;
}

export interface ImportResult {
  notes: number;
  folders: number;
  tasks: number;
  skipped: number;
}

const same = (a: string, b: string) => {
  const n = (x: string) =>
    x
      .toLowerCase()
      .replace(/[\s_-]+/g, " ")
      .trim();
  return n(a) === n(b);
};
const TEXT = /\.(md|markdown|txt)$/i;
const day = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Notion appends a 32-character id to every file and folder name. */
const stripNotionId = (s: string) => s.replace(/\s[0-9a-f]{32}$/i, "");

function findNode(nodes: FolderNode[], id: string): FolderNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const deeper = findNode(n.children, id);
    if (deeper) return deeper;
  }
  return undefined;
}

export async function importFiles(
  store: LocalStore,
  files: ImportFile[],
  onProgress: (done: number, total: number) => void = () => {},
  now: Date = new Date(),
): Promise<ImportResult> {
  const items: { path: string[]; name: string; markdown: string; tags: string[] }[] = [];
  const tasks: ImportTask[] = [];
  let skipped = 0;
  const today = day(now);
  const take = (path: string, read: () => string): boolean => {
    if (TEXT.test(path) && !path.startsWith("__MACOSX/")) {
      const parts = path.split("/").filter(Boolean);
      const file = parts.pop() ?? "";
      items.push({
        path: parts.map(stripNotionId),
        name: stripNotionId(file.replace(TEXT, "")),
        markdown: read(),
        tags: [],
      });
    } else if (importKind(path)) {
      const c = convertExport(path, read(), today);
      if (!c) return false;
      skipped += c.skipped;
      const offset = tasks.length;
      for (const n of c.notes)
        items.push({ path: n.path, name: n.title, markdown: n.markdown, tags: n.tags });
      for (const t of c.tasks)
        tasks.push({ ...t, parent: t.parent === null ? null : t.parent + offset });
    } else {
      return false;
    }
    return true;
  };
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      let entries: Record<string, Uint8Array> = {};
      try {
        entries = unzipSync(await f.bytes());
      } catch {
        skipped++;
        continue;
      }
      for (const [name, data] of Object.entries(entries)) {
        if (name.endsWith("/")) continue;
        if (!take(name, () => strFromU8(data)) && name !== "data.json") skipped++;
      }
    } else if (TEXT.test(f.name) || importKind(f.name)) {
      const body = await f.text();
      if (!take(f.name, () => body)) skipped++;
    } else {
      skipped++;
    }
  }

  const folderIds = new Map<string, string>();
  const folderFor = (path: string[]): string | null => {
    let parent: string | null = null;
    let key = "";
    for (const part of path) {
      key += `/${part}`;
      let id = folderIds.get(key);
      if (!id) {
        const existing: FolderNode[] =
          parent === null
            ? store.folderTree()
            : (findNode(store.folderTree(), parent)?.children ?? []);
        id =
          existing.find((x) => x.name.toLowerCase() === part.toLowerCase())?.id ??
          store.createFolder(part, parent).id;
        folderIds.set(key, id);
      }
      parent = id;
    }
    return parent;
  };
  let done = 0;
  for (const it of items) {
    onProgress(done, items.length);
    const heading = /^#\s+(.+)$/m.exec(it.markdown)?.[1]?.trim();
    try {
      const note = store.createNote({
        title: it.name || heading || "",
        folderId: folderFor(it.path),
        tags: it.tags,
      });
      // a leading "# Title" that only repeats the note's title is not shown twice
      const md = it.markdown.replace(/^\s*#\s+(.+)\r?\n?/, (all, h: string) =>
        same(h, it.name) ? "" : all,
      );
      if (md.trim() !== "") {
        const body = markdownBody(md);
        store.appendBody(note.id, body.update, body.text);
      }
      done++;
    } catch {
      skipped++;
    }
    // let the screen draw between notes
    await new Promise((r) => setTimeout(r, 0));
  }
  onProgress(done, items.length);

  // a step comes after the task it belongs to, so its parent is made first
  const taskIds: string[] = [];
  for (const t of tasks) {
    const parentId = t.parent === null ? null : taskIds[t.parent] || null;
    try {
      taskIds.push(
        store.createTask({
          title: t.title,
          day: t.day,
          startMin: t.startMin,
          repeat: t.repeat,
          list: t.list,
          priority: t.priority,
          parentId,
        }).id,
      );
    } catch {
      taskIds.push("");
      skipped++;
    }
  }
  return {
    notes: done,
    folders: folderIds.size,
    tasks: taskIds.filter(Boolean).length,
    skipped,
  };
}
