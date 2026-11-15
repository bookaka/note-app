/**
 * Search over title, body text and tags, all folded (no diacritics, lower case), so "hop" finds
 * "họp" and the reverse. Every query word must match the start of a word (FTS5), or anywhere in
 * the text when this SQLite has no FTS5 (LIKE fallback). Query syntax is never interpreted: only
 * letters and digits reach the database.
 */
import type { StoreContext } from "./context";
import { folderBranch } from "./folders";
import { getNoteRows, type NoteRow, type Place } from "./notes";
import { searchTokens } from "./text";

export { indexNote } from "./search-index";

const MAX_HITS = 200;

export interface SearchHit {
  note: NoteRow;
}

export function search(ctx: StoreContext, query: string, scope?: Place): SearchHit[] {
  const tokens = searchTokens(query);
  if (tokens.length === 0) return [];
  let match: string;
  const matchParams: string[] = [];
  if (ctx.fts) {
    match = "search MATCH ?";
    matchParams.push(tokens.map((t) => `"${t}"*`).join(" "));
  } else {
    match = tokens.map(() => "(s.title LIKE ? OR s.body LIKE ? OR s.tags LIKE ?)").join(" AND ");
    for (const t of tokens) matchParams.push(`%${t}%`, `%${t}%`, `%${t}%`);
  }
  let scopeSql = "";
  const scopeParams: string[] = [];
  if (scope?.kind === "folder") {
    if (scope.id === null) {
      scopeSql = " AND n.folder_id IS NULL";
    } else {
      const branch = folderBranch(ctx, scope.id);
      scopeSql = ` AND n.folder_id IN (${branch.map(() => "?").join(", ")})`;
      scopeParams.push(...branch);
    }
  } else if (scope?.kind === "tag") {
    scopeSql = " AND EXISTS (SELECT 1 FROM json_each(n.tags) WHERE value = ?)";
    scopeParams.push(scope.tag.normalize("NFC").trim().toLowerCase());
  }
  const ids = ctx.db
    .all<{ id: string }>(
      `SELECT n.id FROM search s JOIN notes n ON n.id = s.note_id
       WHERE ${match} AND n.space = ? AND n.deleted_at IS NULL${scopeSql}
       ORDER BY n.updated_at DESC, n.id LIMIT ${MAX_HITS}`,
      ...matchParams,
      ctx.space,
      ...scopeParams,
    )
    .map((r) => r.id);
  return getNoteRows(ctx, ids).map((note) => ({ note }));
}
