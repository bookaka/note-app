/**
 * The page a note link opens (#/s/<token>): the note's title and text, read only, with no sign-in.
 * The text is Markdown from the server, drawn from a parsed tree (never as HTML).
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { parseMarkdown, type Block, type Inline } from "../../mobile/src/markdown-view";
import { useT } from "../../mobile/src/store/provider";
import { LinksClient, type PublicNote } from "../../mobile/src/sync/links";
import { useSession } from "./sync";

function inline(nodes: Inline[]): ReactNode {
  return nodes.map((n, i) => {
    switch (n.kind) {
      case "text":
        return <Fragment key={i}>{n.text}</Fragment>;
      case "bold":
        return <strong key={i}>{inline(n.children)}</strong>;
      case "italic":
        return <em key={i}>{inline(n.children)}</em>;
      case "strike":
        return <s key={i}>{inline(n.children)}</s>;
      case "code":
        return <code key={i}>{n.text}</code>;
      case "link":
        return (
          <a key={i} href={n.href} target="_blank" rel="noopener noreferrer nofollow">
            {inline(n.children)}
          </a>
        );
      case "image":
        return <em key={i}>[{n.alt || "image"}]</em>;
      case "break":
        return <br key={i} />;
    }
  });
}

function blocks(list: Block[]): ReactNode {
  return list.map((b, i) => {
    switch (b.kind) {
      case "heading": {
        const H = `h${Math.min(6, b.level + 1)}` as "h2";
        return <H key={i}>{inline(b.children)}</H>;
      }
      case "paragraph":
        return <p key={i}>{inline(b.children)}</p>;
      case "code":
        return (
          <pre key={i}>
            <code>{b.text}</code>
          </pre>
        );
      case "rule":
        return <hr key={i} />;
      case "quote":
        return (
          <blockquote key={i} className={b.callout ? `callout ${b.callout}` : undefined}>
            {blocks(b.children)}
          </blockquote>
        );
      case "list": {
        const Tag = b.ordered ? "ol" : "ul";
        return (
          <Tag key={i} start={b.ordered ? b.start : undefined}>
            {b.items.map((it, k) => (
              <li key={k} className={it.checked === null ? undefined : "task"}>
                {it.checked !== null && (
                  <input type="checkbox" checked={it.checked} readOnly aria-label="" />
                )}
                <div>{blocks(it.children)}</div>
              </li>
            ))}
          </Tag>
        );
      }
      case "table":
        return (
          <div className="table-wrap" key={i}>
            <table>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) =>
                      r === 0 ? <th key={c}>{inline(cell)}</th> : <td key={c}>{inline(cell)}</td>,
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "details":
        return (
          <details key={i}>
            <summary>{inline(b.summary)}</summary>
            {blocks(b.children)}
          </details>
        );
    }
  });
}

export function PublicNotePage({ token }: { token: string }) {
  const { t } = useT();
  const { api } = useSession();
  const links = useMemo(() => new LinksClient(api), [api]);
  const [note, setNote] = useState<PublicNote | null | undefined>(undefined);
  useEffect(() => {
    links
      .open(token)
      .then(setNote)
      .catch(() => setNote(null));
  }, [token]);
  useEffect(() => {
    document.title = note ? note.title || "calmnote" : "calmnote";
  }, [note]);
  const tree = useMemo(() => (note ? parseMarkdown(note.markdown) : []), [note]);
  return (
    <main className="public-note">
      <header>
        <span className="meta">{t("linkReadOnly")}</span>
        <a className="btn ghost small" href="#/">
          {t("linkWriteYours")}
        </a>
      </header>
      {note === undefined && <div className="sub">{t("linkLoading")}</div>}
      {note === null && (
        <div className="empty" role="alert">
          {t("linkMissing")}
        </div>
      )}
      {note && (
        <article>
          <h1>{note.title}</h1>
          {blocks(tree)}
        </article>
      )}
    </main>
  );
}
