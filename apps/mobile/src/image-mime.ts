const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** The first 12 bytes of base64 text (16 characters), without needing atob. */
function head(base64: string): number[] {
  const out: number[] = [];
  for (let i = 0; i + 4 <= Math.min(16, base64.length); i += 4) {
    // "=" (padding) counts as zero bits; the bytes it stands for are not compared anyway.
    const n = [0, 1, 2, 3].map((k) => {
      const c = base64[i + k] ?? "=";
      return c === "=" ? 0 : ALPHABET.indexOf(c);
    });
    if (n.some((v) => v < 0)) break;
    const v = (n[0]! << 18) | (n[1]! << 12) | (n[2]! << 6) | n[3]!;
    out.push((v >> 16) & 255, (v >> 8) & 255, v & 255);
  }
  return out;
}

const starts = (b: number[], sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** The image type of base64 bytes from their first bytes (magic numbers); null when not a shown type. */
export function imageMimeOf(
  base64: string,
): "image/jpeg" | "image/png" | "image/gif" | "image/webp" | null {
  const b = head(base64);
  if (starts(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts(b, ascii("GIF8"))) return "image/gif";
  if (starts(b, ascii("RIFF")) && starts(b, ascii("WEBP"), 8)) return "image/webp";
  return null;
}
