/**
 * A small Markdown reader for the page a note link opens (pure: it turns the text into a tree and
 * leaves drawing to the screen, so nothing is ever inserted as HTML). It reads what the server writes
 * (package mdnote): headings, paragraphs, lists and checklists (nested by indent), quotes and
 * callouts, fenced code, tables, rules, toggles, and **bold**, *italic*, ~~strike~~, `code` and links.
 * Links are kept only when they go to http, https or mailto.
 */

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "bold" | "italic" | "strike"; children: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "link"; href: string; children: Inline[] }
  | { kind: "image"; alt: string }
  | { kind: "break" };

export interface ListItem {
  checked: boolean | null;
  children: Block[];
}

export type Block =
  | { kind: "heading"; level: number; children: Inline[] }
  | { kind: "paragraph"; children: Inline[] }
  | { kind: "code"; language: string; text: string }
  | { kind: "rule" }
  | { kind: "quote"; callout: string | null; children: Block[] }
  | { kind: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { kind: "table"; rows: Inline[][][] }
  | { kind: "details"; summary: Inline[]; children: Block[] };

/** Whether a link may be followed. */
export function safeHref(href: string): boolean {
  return /^(https?:\/\/|mailto:)/i.test(href.trim());
}

// ---- inline ----------------------------------------------------------------------------------------

function findClose(src: string, mark: string, from: number): number {
  for (let j = from; j < src.length; j++) {
    if (src[j] === "\\") {
      j++;
      continue;
    }
    if (src.startsWith(mark, j) && j > from) return j;
  }
  return -1;
}

/** One construct that starts at i, and where it ends; null when the text at i is plain. */
function construct(src: string, i: number, depth: number): { node: Inline[]; next: number } | null {
  const c = src[i]!;
  if (c === " " && src.startsWith("  \n", i)) return { node: [{ kind: "break" }], next: i + 3 };
  if (c === "`") {
    let ticks = 1;
    while (src[i + ticks] === "`") ticks++;
    const fence = "`".repeat(ticks);
    const end = src.indexOf(fence, i + ticks);
    if (end !== -1) {
      return { node: [{ kind: "code", text: src.slice(i + ticks, end) }], next: end + ticks };
    }
    return null;
  }
  if (c === "!" && src[i + 1] === "[") {
    const m = /^!\[((?:[^\]\\]|\\.)*)\]\(([^)]*)\)/.exec(src.slice(i));
    if (m)
      return {
        node: [{ kind: "image", alt: m[1]!.replace(/\\(.)/g, "$1") }],
        next: i + m[0].length,
      };
    return null;
  }
  if (c === "[") {
    const m = /^\[((?:[^\]\\]|\\.)*)\]\(([^)\s]*)\)/.exec(src.slice(i));
    if (m) {
      const children = parseInline(m[1]!, depth + 1);
      return {
        node: safeHref(m[2]!) ? [{ kind: "link", href: m[2]!, children }] : children,
        next: i + m[0].length,
      };
    }
    return null;
  }
  for (const [mark, kind] of [
    ["**", "bold"],
    ["~~", "strike"],
    ["*", "italic"],
  ] as const) {
    if (src.startsWith(mark, i)) {
      const end = findClose(src, mark, i + mark.length);
      if (end !== -1) {
        return {
          node: [{ kind, children: parseInline(src.slice(i + mark.length, end), depth + 1) }],
          next: end + mark.length,
        };
      }
    }
  }
  return null;
}

/** How deep marks and quotes may nest: a note is text from anyone, so a pile of `*` or `>` must not recurse. */
const MAX_DEPTH = 16;

export function parseInline(src: string, depth = 0): Inline[] {
  if (depth > MAX_DEPTH) return src === "" ? [] : [{ kind: "text", text: src }];
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text !== "") out.push({ kind: "text", text });
    text = "";
  };
  let i = 0;
  while (i < src.length) {
    if (src[i] === "\\" && i + 1 < src.length) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    const hit = construct(src, i, depth);
    if (hit) {
      flush();
      out.push(...hit.node);
      i = hit.next;
      continue;
    }
    text += src[i];
    i++;
  }
  flush();
  return out;
}

// ---- blocks ----------------------------------------------------------------------------------------

const FENCE = /^(`{3,})\s*([^`]*)$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const RULE = /^(?:-{3,}|\*{3,}|_{3,})\s*$/;
const LIST = /^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/;

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

export function parseMarkdown(md: string): Block[] {
  return parseLines(md.replace(/\r\n?/g, "\n").split("\n"), 0);
}

function parseLines(lines: string[], depth: number): Block[] {
  if (depth > MAX_DEPTH) {
    const text = lines.join("\n").trim();
    return text === "" ? [] : [{ kind: "paragraph", children: [{ kind: "text", text }] }];
  }
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const close = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith(close)) body.push(lines[i++]!);
      i++; // the closing fence
      out.push({ kind: "code", language: fence[2]!.trim(), text: body.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      out.push({
        kind: "heading",
        level: heading[1]!.length,
        children: parseInline(heading[2]!.trim()),
      });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push({ kind: "rule" });
      i++;
      continue;
    }
    if (line.startsWith(">")) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.startsWith(">")) {
        body.push(lines[i]!.replace(/^> ?/, ""));
        i++;
      }
      const callout = /^\[!([A-Za-z]+)\]\s*$/.exec(body[0] ?? "");
      if (callout) body.shift();
      out.push({
        kind: "quote",
        callout: callout ? callout[1]!.toLowerCase() : null,
        children: parseLines(body, depth + 1),
      });
      continue;
    }
    if (line.trim() === "<details>") {
      const body: string[] = [];
      i++;
      while (i < lines.length && lines[i]!.trim() !== "</details>") body.push(lines[i++]!);
      i++;
      const first = body[0] ?? "";
      const summary = /^<summary>(.*)<\/summary>$/.exec(first.trim());
      out.push({
        kind: "details",
        summary: parseInline(summary ? summary[1]! : ""),
        children: parseLines(summary ? body.slice(1) : body, depth + 1),
      });
      continue;
    }
    if (line.includes("|") && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1] ?? "")) {
      const rows: Inline[][][] = [];
      const cells = (l: string) =>
        l
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split(/(?<!\\)\|/)
          .map((c) => parseInline(c.trim().replace(/\\\|/g, "|")));
      rows.push(cells(line));
      i += 2; // the header and its separator
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim() !== "") {
        rows.push(cells(lines[i]!));
        i++;
      }
      out.push({ kind: "table", rows });
      continue;
    }
    const first = LIST.exec(line);
    if (first) {
      const base = first[1]!.length;
      const ordered = first[3] !== undefined;
      const items: ListItem[] = [];
      const start = ordered ? Number(first[3]) : 1;
      while (i < lines.length) {
        const m = LIST.exec(lines[i]!);
        if (!m || m[1]!.length !== base || (m[3] !== undefined) !== ordered) break;
        let text = m[4]!;
        let checked: boolean | null = null;
        const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
        if (task) {
          checked = task[1] !== " ";
          text = task[2]!;
        }
        i++;
        const rest: string[] = [text];
        // what belongs to the item: lines indented deeper than its marker, and blank lines between
        while (i < lines.length) {
          const next = lines[i]!;
          if (next.trim() === "") {
            const ahead = lines[i + 1];
            if (ahead !== undefined && ahead.trim() !== "" && indentOf(ahead) > base) {
              rest.push("");
              i++;
              continue;
            }
            break;
          }
          if (indentOf(next) <= base) break;
          rest.push(next);
          i++;
        }
        const pad = Math.min(
          ...rest
            .slice(1)
            .filter((l) => l.trim() !== "")
            .map((l) => indentOf(l)),
          Infinity,
        );
        const inner = rest.map((l, k) => (k === 0 || pad === Infinity ? l : l.slice(pad)));
        items.push({ checked, children: parseLines(inner, depth + 1) });
      }
      out.push({ kind: "list", ordered, start, items });
      continue;
    }
    // a paragraph: lines up to a blank line or the start of another block
    const para: string[] = [];
    while (i < lines.length) {
      const l = lines[i]!;
      if (
        l.trim() === "" ||
        (para.length > 0 &&
          (FENCE.test(l) || HEADING.test(l) || RULE.test(l) || l.startsWith(">") || LIST.test(l)))
      ) {
        break;
      }
      para.push(l);
      i++;
    }
    out.push({ kind: "paragraph", children: parseInline(para.join("\n")) });
  }
  return out;
}
