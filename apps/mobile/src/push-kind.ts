/**
 * What a push is for. The server puts `{"kind": "sync" | "notice"}` in its data; the system hands it over
 * as it is, or as a JSON text under `dataString` or `body`, depending on the platform and on whether the
 * app was running.
 */
export function pushKind(data: unknown): "sync" | "notice" | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  if (d.kind === "sync" || d.kind === "notice") return d.kind;
  for (const packed of [d.dataString, d.body]) {
    if (typeof packed !== "string") {
      const kind = pushKind(packed);
      if (kind) return kind;
      continue;
    }
    try {
      const kind = pushKind(JSON.parse(packed));
      if (kind) return kind;
    } catch {
      // some other text
    }
  }
  return null;
}
