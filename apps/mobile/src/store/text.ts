/**
 * Text rules of the local store: folding for search, and cleaning of names, tags and titles. The
 * limits match the server contract (title 500, tag 64, 50 tags) plus folder names (200, new).
 */
export const MAX_TITLE_CHARS = 500;
export const MAX_FOLDER_NAME_CHARS = 200;
export const MAX_TAG_CHARS = 64;
export const MAX_TAGS = 50;

export class InvalidNameError extends Error {
  constructor() {
    super("folder name must be 1 to 200 characters");
    this.name = "InvalidNameError";
  }
}

export class InvalidTagError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTagError";
  }
}

export class InvalidTitleError extends Error {
  constructor() {
    super("title must be at most 500 characters");
    this.name = "InvalidTitleError";
  }
}

/** Characters (code points), not UTF-16 units. */
function charCount(s: string): number {
  return [...s].length;
}

/** Lower case without diacritics ("Đà Nẵng" → "da nang"), whitespace collapsed. */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** The folded words of a query: letters and digits only, so search syntax is never interpreted. */
export function searchTokens(query: string): string[] {
  return fold(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0);
}

export function cleanName(name: string): string {
  const clean = name.normalize("NFC").replace(/\s+/g, " ").trim();
  if (clean.length === 0 || charCount(clean) > MAX_FOLDER_NAME_CHARS) throw new InvalidNameError();
  return clean;
}

export function cleanTitle(title: string): string {
  const clean = title.normalize("NFC");
  if (charCount(clean) > MAX_TITLE_CHARS) throw new InvalidTitleError();
  return clean;
}

export function cleanTags(tags: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const tag = raw.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
    if (tag.length === 0) continue;
    if (charCount(tag) > MAX_TAG_CHARS)
      throw new InvalidTagError("a tag must be at most 64 characters");
    const key = fold(tag);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  if (out.length > MAX_TAGS) throw new InvalidTagError("a note can have at most 50 tags");
  return out;
}

const collator = new Intl.Collator("vi", { sensitivity: "base", numeric: true });

/** Vietnamese name order, numbers by value ("Mục 2" before "Mục 10"). */
export function compareNames(a: string, b: string): number {
  return collator.compare(a, b);
}
