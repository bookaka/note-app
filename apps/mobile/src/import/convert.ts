/**
 * Notes and tasks from other apps, read from the files those apps export:
 *  - Google Keep: the .json files of a Google Takeout ("Keep" folder),
 *  - Evernote: .enex files (one per notebook),
 *  - Apple Notes: .html or .txt files from an exporter (Apple's own Notes app only exports PDF),
 *  - Todoist: the .csv of a project.
 * Everything becomes plain Markdown notes (with their labels as tags) and tasks; the caller puts
 * them in the store. Nothing here touches the network or the store, so it is easy to test.
 */
import { htmlToMarkdown, decodeEntities } from "./html";
import { parseQuickAdd } from "../tasks/parse";
import { isDay, MAX_LIST, MAX_TITLE, type Repeat } from "../tasks/model";

export interface ImportNote {
  /** Folder names from the top, e.g. ["Evernote", "Recipes"]. */
  path: string[];
  title: string;
  markdown: string;
  tags: string[];
}

export interface ImportTask {
  title: string;
  day: string | null;
  startMin: number | null;
  repeat: Repeat;
  list: string;
  priority: boolean;
  /** Index (in the same list) of the task this is a step of, if any. */
  parent: number | null;
}

export interface Converted {
  notes: ImportNote[];
  tasks: ImportTask[];
  /** Pictures, files and other things that could not be carried over. */
  skipped: number;
}

const empty = (): Converted => ({ notes: [], tasks: [], skipped: 0 });
const base = (path: string) => path.split("/").pop() ?? path;
const stem = (path: string) => base(path).replace(/\.[^.]+$/, "");

/** What kind of export a file is, from its name; null when it is not one this module reads. */
export function importKind(path: string): "keep" | "enex" | "html" | "csv" | null {
  if (/^__MACOSX\//.test(path) || base(path).startsWith("._")) return null;
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  if (ext === "enex") return "enex";
  if (ext === "csv") return "csv";
  if (ext === "html" || ext === "htm") {
    // a Takeout writes every Keep note twice (.json and .html); the .json is read
    return /(^|\/)Keep\//i.test(path) ? null : "html";
  }
  if (ext === "json") return base(path).toLowerCase() === "data.json" ? null : "keep";
  return null;
}

const firstLine = (s: string) =>
  [...(s.split("\n").find((l) => l.trim() !== "") ?? "").replace(/^#+\s*/, "").trim()]
    .slice(0, 80)
    .join("");

/** One Google Keep note (.json from Takeout). */
function fromKeep(data: string): Converted {
  const out = empty();
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(data) as Record<string, unknown>;
  } catch {
    out.skipped++;
    return out;
  }
  if (!j || typeof j !== "object" || !("textContent" in j || "listContent" in j)) {
    out.skipped++;
    return out;
  }
  if (j.isTrashed === true) return out;
  const lines: string[] = [];
  if (typeof j.textContent === "string" && j.textContent.trim() !== "") lines.push(j.textContent);
  if (Array.isArray(j.listContent)) {
    const items = (j.listContent as { text?: unknown; isChecked?: unknown }[])
      .filter((i) => typeof i.text === "string" && i.text.trim() !== "")
      .map((i) => `- [${i.isChecked === true ? "x" : " "}] ${String(i.text).trim()}`);
    if (items.length > 0) lines.push(items.join("\n"));
  }
  if (Array.isArray(j.annotations)) {
    for (const a of j.annotations as { url?: unknown; title?: unknown }[]) {
      if (typeof a.url === "string" && /^https?:/i.test(a.url)) {
        lines.push(`[${typeof a.title === "string" && a.title ? a.title : a.url}](${a.url})`);
      }
    }
  }
  if (Array.isArray(j.attachments)) out.skipped += j.attachments.length;
  const markdown = lines.join("\n\n");
  const title = (typeof j.title === "string" ? j.title.trim() : "") || firstLine(markdown);
  if (title === "" && markdown === "") return out;
  const tags = Array.isArray(j.labels)
    ? (j.labels as { name?: unknown }[])
        .map((l) => (typeof l.name === "string" ? l.name : ""))
        .filter(Boolean)
    : [];
  out.notes.push({ path: ["Google Keep"], title, markdown, tags });
  return out;
}

/** An Evernote notebook (.enex): its notes, tags and checkboxes; pictures and files are counted. */
function fromEnex(path: string, data: string): Converted {
  const out = empty();
  const notebook = stem(path) || "Evernote";
  const stripped = data.replace(/<resource>[\s\S]*?<\/resource>/g, () => {
    out.skipped++;
    return "";
  });
  for (const m of stripped.matchAll(/<note>([\s\S]*?)<\/note>/g)) {
    const note = m[1]!;
    const title = decodeEntities(/<title>([\s\S]*?)<\/title>/.exec(note)?.[1] ?? "").trim();
    const raw = /<content>([\s\S]*?)<\/content>/.exec(note)?.[1] ?? "";
    const cdata = /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(raw)?.[1];
    const { markdown, media } = htmlToMarkdown(cdata ?? decodeEntities(raw));
    out.skipped += media;
    const tags = [...note.matchAll(/<tag>([\s\S]*?)<\/tag>/g)]
      .map((t) => decodeEntities(t[1]!).trim())
      .filter(Boolean);
    if (title === "" && markdown === "") continue;
    out.notes.push({ path: [notebook], title: title || firstLine(markdown), markdown, tags });
  }
  return out;
}

/** An HTML page exported from Apple Notes (or any app that writes HTML). */
function fromHtml(path: string, data: string): Converted {
  const out = empty();
  const { markdown, media } = htmlToMarkdown(data);
  out.skipped += media;
  const title = decodeEntities(/<title>([\s\S]*?)<\/title>/i.exec(data)?.[1] ?? "").trim();
  if (markdown === "" && title === "") return out;
  const dirs = path.split("/").slice(0, -1);
  out.notes.push({ path: dirs, title: title || stem(path), markdown, tags: [] });
  return out;
}

/** CSV with quoted fields (commas, quotes and line breaks inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  row.push(field);
  if (row.some((f) => f !== "")) rows.push(row);
  return rows;
}

const clip = (s: string, n: number) => [...s].slice(0, n).join("");

/** A Todoist project export: tasks (with steps by indent, sections as part of the list name). */
function fromTodoist(path: string, data: string, today: string): Converted {
  const out = empty();
  const rows = parseCsv(data);
  const head = rows[0]?.map((h) => h.trim().toUpperCase()) ?? [];
  const col = (n: string) => head.indexOf(n);
  if (col("TYPE") < 0 || col("CONTENT") < 0) {
    out.skipped++;
    return out;
  }
  const project = stem(path);
  let section = "";
  const parents: number[] = []; // parents[indent - 1] = index of the latest task at that indent
  const notes: string[] = [];
  const get = (r: string[], n: string) => (r[col(n)] ?? "").trim();
  for (const r of rows.slice(1)) {
    const type = get(r, "TYPE").toLowerCase();
    const content = get(r, "CONTENT");
    if (type === "section") {
      section = content;
      parents.length = 0;
      continue;
    }
    if (type !== "task" || content === "") continue;
    const indent = Math.max(1, parseInt(get(r, "INDENT"), 10) || 1);
    const due = get(r, "DATE");
    let day: string | null = null;
    let startMin: number | null = null;
    let repeat: Repeat = "none";
    if (due) {
      const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(due);
      if (iso && isDay(iso[1])) {
        day = iso[1]!;
        if (iso[2]) startMin = Number(iso[2]) * 60 + Number(iso[3]);
      } else {
        const p = parseQuickAdd(due, today);
        day = p.day;
        startMin = p.startMin;
        repeat = p.repeat;
      }
    }
    const parentIdx = indent > 1 ? (parents[indent - 2] ?? null) : null;
    const list = clip(section ? `${project} · ${section}` : project, MAX_LIST);
    parents[indent - 1] = out.tasks.length;
    parents.length = indent;
    out.tasks.push({
      title: clip(content, MAX_TITLE),
      day: parentIdx === null ? day : null,
      startMin: parentIdx === null ? startMin : null,
      repeat: parentIdx === null ? repeat : "none",
      list,
      // Todoist writes 1 for its most urgent level and 4 for none
      priority: get(r, "PRIORITY") === "1",
      parent: parentIdx,
    });
    const desc = get(r, "DESCRIPTION");
    if (desc) notes.push(`- **${content}**: ${desc.replace(/\n+/g, " ")}`);
  }
  if (notes.length > 0) {
    out.notes.push({
      path: ["Todoist"],
      title: `Todoist · ${project}`,
      markdown: notes.join("\n"),
      tags: [],
    });
  }
  return out;
}

/** Reads one exported file; null when it is not an export this module knows. */
export function convertExport(path: string, data: string, today: string): Converted | null {
  switch (importKind(path)) {
    case "keep":
      return fromKeep(data);
    case "enex":
      return fromEnex(path, data);
    case "html":
      return fromHtml(path, data);
    case "csv":
      return fromTodoist(path, data, today);
    default:
      return null;
  }
}
