/**
 * What the "pick a folder" and "pick a note" boxes list. With nothing typed: the folder tree, or the
 * notes opened last. With something typed: every folder or titled note whose name has all the words,
 * whatever the accents ("da nang" finds "Đà Nẵng").
 */
import type { FolderNode, LocalStore } from "./store";
import { fold } from "./store/text";

/** Whether the name has every word of the query. */
export function nameMatches(query: string, name: string): boolean {
  const have = fold(name);
  return fold(query)
    .split(/\s+/)
    .every((word) => have.includes(word));
}

export interface FolderChoice {
  id: string;
  name: string;
  depth: number;
  /** The names from the top down, for a list that no longer shows the tree. */
  path: string;
}

/** The folders in tree order; the excluded ones go with everything below them. */
export function folderChoices(
  tree: FolderNode[],
  query = "",
  exclude?: ReadonlySet<string>,
): FolderChoice[] {
  const out: FolderChoice[] = [];
  const walk = (nodes: FolderNode[], trail: string[]) => {
    for (const n of nodes) {
      if (exclude?.has(n.id)) continue;
      const path = [...trail, n.name];
      if (nameMatches(query, n.name)) {
        out.push({ id: n.id, name: n.name, depth: trail.length, path: path.join(" / ") });
      }
      walk(n.children, path);
    }
  };
  walk(tree, []);
  return out;
}

const MAX_FOUND = 50;

/** Notes to link to or to nest under, never the open one; `title` is empty for an unnamed note. */
export function noteChoices(
  store: Pick<LocalStore, "recentNotes" | "listAllNotes">,
  openId: string,
  query: string,
  recent = 30,
): { id: string; title: string }[] {
  const found =
    query.trim() === ""
      ? store.recentNotes(recent)
      : store
          .listAllNotes()
          .filter((n) => n.title.trim() !== "" && nameMatches(query, n.title))
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, MAX_FOUND + 1);
  return found
    .filter((n) => n.id !== openId)
    .slice(0, MAX_FOUND)
    .map((n) => ({ id: n.id, title: n.title.trim() }));
}
