/**
 * HTML (and Evernote's ENML) to Markdown, with no DOM, so it runs the same in the browser, on the
 * phone and in tests. It covers what notes apps write: paragraphs, headings, bold/italic/strike,
 * links, lists (nested), checkboxes, quotes, code, rules and simple tables. Pictures and files are
 * not carried over; they are counted so the person can be told.
 */

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const attr = (attrs: string, name: string): string | undefined => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(
    attrs,
  );
  const v = m?.[1] ?? m?.[2] ?? m?.[3];
  return v === undefined ? undefined : decodeEntities(v);
};

export function htmlToMarkdown(html: string): { markdown: string; media: number } {
  let src = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|style|script)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>/gi, "");
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(src);
  if (body) src = body[1]!;

  let out = "";
  let media = 0;
  let pre = false;
  let quote = 0;
  const lists: { ordered: boolean; n: number }[] = [];
  const links: string[] = [];
  let cell = 0;

  const atLineStart = () => out === "" || out.endsWith("\n");
  const put = (s: string) => {
    if (s === "") return;
    if (quote > 0 && atLineStart()) out += "> ".repeat(quote);
    out += s;
  };
  const ensure = (n: number) => {
    if (out === "") return;
    const have = /\n*$/.exec(out)![0].length;
    if (have < n) out += "\n".repeat(n - have);
  };

  const tag = /<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+|<)/g;
  for (let m = tag.exec(src); m; m = tag.exec(src)) {
    if (m[4] !== undefined) {
      let t = decodeEntities(m[4]);
      if (!pre) {
        t = t.replace(/\s+/g, " ");
        if (atLineStart() || out.endsWith(" ")) t = t.replace(/^ /, "");
      }
      put(t);
      continue;
    }
    const closing = m[1] === "/";
    const name = m[2]!.toLowerCase();
    const attrs = m[3] ?? "";
    switch (name) {
      case "br":
        out += "\n";
        break;
      case "p":
      case "blockquote":
        ensure(2);
        if (name === "blockquote") quote += closing ? -1 : 1;
        quote = Math.max(0, quote);
        break;
      case "div":
      case "tr":
        ensure(1);
        if (name === "tr") cell = 0;
        break;
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
        ensure(2);
        if (!closing) put(`${"#".repeat(Number(name[1]))} `);
        break;
      case "b":
      case "strong":
        put("**");
        break;
      case "i":
      case "em":
        put("_");
        break;
      case "s":
      case "strike":
      case "del":
        put("~~");
        break;
      case "code":
        if (!pre) put("`");
        break;
      case "pre":
        if (closing) {
          if (!out.endsWith("\n")) out += "\n";
          out += "```\n\n";
        } else {
          ensure(2);
          put("```\n");
        }
        pre = !closing;
        break;
      case "hr":
        ensure(2);
        put("---");
        ensure(2);
        break;
      case "a": {
        if (closing) {
          const href = links.pop();
          if (href) put(`](${href})`);
        } else {
          const href = attr(attrs, "href") ?? "";
          const ok = /^(https?:|mailto:)/i.test(href) ? href : "";
          links.push(ok);
          if (ok) put("[");
        }
        break;
      }
      case "ul":
      case "ol":
        if (closing) {
          lists.pop();
          ensure(lists.length === 0 ? 2 : 1);
        } else {
          ensure(lists.length === 0 ? 2 : 1);
          lists.push({ ordered: name === "ol", n: 0 });
        }
        break;
      case "li":
        if (!closing && lists.length > 0) {
          ensure(1);
          const l = lists[lists.length - 1]!;
          put(`${"  ".repeat(lists.length - 1)}${l.ordered ? `${++l.n}. ` : "- "}`);
        } else if (closing) {
          ensure(1);
        }
        break;
      case "en-todo": {
        const done = /^true$/i.test(attr(attrs, "checked") ?? "");
        if (lists.length === 0) {
          ensure(1);
          put(`- [${done ? "x" : " "}] `);
        } else {
          put(`[${done ? "x" : " "}] `);
        }
        break;
      }
      case "td":
      case "th":
        if (!closing) {
          if (cell++ > 0) put(" | ");
        }
        break;
      case "en-media":
      case "img":
        media++;
        break;
      default:
        break;
    }
  }

  const markdown = out
    .replace(/(\*\*|_|~~)[ \t]*\1/g, "")
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { markdown, media };
}
