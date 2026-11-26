/**
 * A backup of everything in the browser as one zip (each note as a Markdown file, in its folders,
 * and a data.json with folders, notes, tags and tasks), and the way back: Markdown files or a zip
 * (from this app, or from another notes app such as a Notion export) become notes.
 */
import * as Y from "yjs";
import { DocHost } from "../../mobile/src/doc-host";
import { exportFileName, toMarkdown } from "../../mobile/src/export";
import type { FolderNode, LocalStore } from "../../mobile/src/store";
import { editorHtml } from "./editor-html";
import { FrameBridge } from "./frame-bridge";
import { readZip, text, utf8, writeZip, type ZipEntry } from "./zip";

/** A file or folder name that is safe in a zip path. */
const safe = (name: string, fallback: string) =>
  exportFileName(name, fallback).replace(/[\\/]/g, "-").slice(0, 80) || fallback;

function folderPaths(nodes: FolderNode[], base: string[] = [], out = new Map<string, string[]>()) {
  for (const n of nodes) {
    const path = [...base, safe(n.name, "folder")];
    out.set(n.id, path);
    folderPaths(n.children, path, out);
  }
  return out;
}

export function buildBackup(store: LocalStore): { name: string; bytes: Uint8Array; notes: number } {
  const paths = folderPaths(store.folderTree());
  const used = new Set<string>();
  const entries: ZipEntry[] = [];
  const noteMeta: unknown[] = [];
  for (const n of store.listAllNotes()) {
    const doc = new Y.Doc();
    for (const u of store.loadBody(n.id)) {
      try {
        Y.applyUpdate(doc, u);
      } catch {
        // skip a damaged stored update
      }
    }
    const dir = n.folderId ? (paths.get(n.folderId) ?? []) : [];
    let file = [...dir, `${safe(n.title, "note")}.md`].join("/");
    for (let i = 2; used.has(file.toLowerCase()); i++) {
      file = [...dir, `${safe(n.title, "note")} (${i}).md`].join("/");
    }
    used.add(file.toLowerCase());
    entries.push({ name: file, data: utf8(toMarkdown(doc, n.title)) });
    noteMeta.push({
      id: n.id,
      title: n.title,
      file,
      folderId: n.folderId,
      parentId: store.parentOf(n.id),
      tags: n.tags,
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
    });
  }
  const flat: unknown[] = [];
  const walk = (nodes: FolderNode[]) => {
    for (const f of nodes) {
      flat.push({ id: f.id, parentId: f.parentId, name: f.name });
      walk(f.children);
    }
  };
  walk(store.folderTree());
  entries.push({
    name: "data.json",
    data: utf8(
      JSON.stringify(
        {
          app: "notes",
          version: 1,
          exportedAt: new Date().toISOString(),
          folders: flat,
          notes: noteMeta,
          tasks: store.listTasks(),
        },
        null,
        2,
      ),
    ),
  });
  const day = new Date().toISOString().slice(0, 10);
  return { name: `notes-backup-${day}.zip`, bytes: writeZip(entries), notes: noteMeta.length };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Puts Markdown into a note by letting a hidden editor turn it into blocks (the app's own parser). */
async function fillWithMarkdown(
  store: LocalStore,
  noteId: string,
  markdown: string,
): Promise<void> {
  const iframe = document.createElement("iframe");
  iframe.sandbox.add("allow-scripts");
  iframe.style.cssText = "position:fixed;left:-9999px;top:0;width:600px;height:400px;border:0";
  iframe.srcdoc = editorHtml;
  document.body.append(iframe);
  const bridge = new FrameBridge();
  bridge.attach(iframe);
  const host = new DocHost({
    bridge,
    persistence: {
      load: () => store.loadBody(noteId),
      append: (update, plain) => store.appendBody(noteId, update, plain),
    },
  });
  try {
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("editor did not start")), 15_000);
      const off = bridge.onMessage((m) => {
        if (m.type === "ready") {
          clearTimeout(timer);
          off();
          resolve();
        }
      });
    });
    await host.start();
    await ready;
    bridge.send({ type: "command", command: { name: "insertMarkdown", markdown } });
    await sleep(500);
  } finally {
    await host.stop();
    bridge.attach(null);
    iframe.remove();
  }
}

/** "Title 0a1b…32 hex" (a Notion file or folder name) without the id. */
const stripNotionId = (name: string) => name.replace(/\s+[0-9a-f]{32}$/i, "").trim();

export interface ImportResult {
  notes: number;
  folders: number;
  skipped: number;
}

/** Files picked by the person: .md or .txt files, or zips that hold them. */
export async function importFiles(
  store: LocalStore,
  files: File[],
  onProgress: (done: number, total: number) => void,
): Promise<ImportResult> {
  const items: { path: string[]; name: string; markdown: string }[] = [];
  let skipped = 0;
  const add = (fullPath: string, markdown: string) => {
    const parts = fullPath.split("/").filter(Boolean);
    const file = parts.pop() ?? "";
    items.push({
      path: parts.map(stripNotionId),
      name: stripNotionId(file.replace(/\.(md|markdown|txt)$/i, "")),
      markdown,
    });
  };
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      for (const e of await readZip(await f.arrayBuffer())) {
        if (/\.(md|markdown|txt)$/i.test(e.name) && !e.name.startsWith("__MACOSX/"))
          add(e.name, text(e.data));
        else if (e.name !== "data.json") skipped++;
      }
    } else if (/\.(md|markdown|txt)$/i.test(f.name)) {
      add(f.name, await f.text());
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
  const before = new Set(folderIds.keys());
  for (const it of items) {
    onProgress(done, items.length);
    // the first heading is the title when the file has no better one
    const heading = /^#\s+(.+)$/m.exec(it.markdown)?.[1]?.trim();
    const note = store.createNote({
      title: it.name || heading || "",
      folderId: folderFor(it.path),
    });
    await fillWithMarkdown(store, note.id, it.markdown);
    done++;
  }
  onProgress(done, items.length);
  return { notes: done, folders: folderIds.size - before.size, skipped };
}

function findNode(nodes: FolderNode[], id: string): FolderNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const deeper = findNode(n.children, id);
    if (deeper) return deeper;
  }
  return undefined;
}
