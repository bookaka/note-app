/**
 * The other people's cursors in the open note (P11), kept by the note screen: one per device,
 * dropped when its person leaves the presence list or after 60 s without news (a lost socket).
 * Colours are picked from the user id, so a person keeps one colour on every phone.
 */
import type { RemoteCursor } from "@note/shared";

const COLORS = [
  "#e53935",
  "#8e24aa",
  "#3949ab",
  "#00897b",
  "#f4511e",
  "#6d4c41",
  "#c0ca33",
  "#1e88e5",
];
export const CURSOR_TTL_MS = 60_000;

export function colorFor(userId: string): string {
  let h = 0;
  for (const ch of userId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length]!;
}

interface Entry {
  userId: string;
  email: string;
  cursor: string;
  at: number;
}

export class CursorBoard {
  private readonly byDevice = new Map<string, Entry>();

  /** A cursor frame; returns true when what is shown changed. */
  put(c: { from: string; userId: string; email: string; cursor: string }, now: number): boolean {
    if (c.cursor === "") return this.byDevice.delete(c.from);
    const old = this.byDevice.get(c.from);
    this.byDevice.set(c.from, { userId: c.userId, email: c.email, cursor: c.cursor, at: now });
    return old?.cursor !== c.cursor;
  }

  /** Keeps only the cursors of people still present; returns true when some were dropped. */
  keepPresent(userIds: Set<string>): boolean {
    let changed = false;
    for (const [k, e] of this.byDevice) {
      if (!userIds.has(e.userId)) changed = this.byDevice.delete(k) || changed;
    }
    return changed;
  }

  /** Drops cursors not heard from for CURSOR_TTL_MS; returns true when some were dropped. */
  expire(now: number): boolean {
    let changed = false;
    for (const [k, e] of this.byDevice) {
      if (now - e.at > CURSOR_TTL_MS) changed = this.byDevice.delete(k) || changed;
    }
    return changed;
  }

  list(): RemoteCursor[] {
    return [...this.byDevice].map(([id, e]) => ({
      id,
      name: e.email,
      color: colorFor(e.userId),
      cursor: e.cursor,
    }));
  }
}
