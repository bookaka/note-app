/** The new-password check of the change-password dialog: 12 to 72 bytes (bcrypt), typed twice. */
import type { MessageKey } from "./i18n";

export function newPasswordProblem(next: string, again: string): MessageKey | null {
  const bytes = new TextEncoder().encode(next).length;
  if (bytes < 12 || bytes > 72) return "passwordRule";
  if (next !== again) return "passwordsDiffer";
  return null;
}
