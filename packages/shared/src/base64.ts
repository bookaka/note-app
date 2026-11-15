/**
 * Base64 helpers that work everywhere (Node, the React Native app, the web view) without
 * `Buffer`, which React Native does not provide. Standard alphabet with `=` padding.
 */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const LOOKUP: Record<string, number> = {};
for (let i = 0; i < ALPHABET.length; i += 1) LOOKUP[ALPHABET.charAt(i)] = i;

export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    chunks.push(
      ALPHABET.charAt((triple >> 18) & 63) +
        ALPHABET.charAt((triple >> 12) & 63) +
        (i + 1 < bytes.length ? ALPHABET.charAt((triple >> 6) & 63) : "=") +
        (i + 2 < bytes.length ? ALPHABET.charAt(triple & 63) : "="),
    );
  }
  return chunks.join("");
}

export function base64ToBytes(text: string): Uint8Array {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
    throw new Error("invalid base64");
  }
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const bytes = new Uint8Array((text.length / 4) * 3 - padding);
  let out = 0;
  for (let i = 0; i < text.length; i += 4) {
    const c0 = LOOKUP[text.charAt(i)] ?? 0;
    const c1 = LOOKUP[text.charAt(i + 1)] ?? 0;
    const c2 = LOOKUP[text.charAt(i + 2)] ?? 0;
    const c3 = LOOKUP[text.charAt(i + 3)] ?? 0;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (out < bytes.length) bytes[out++] = (triple >> 16) & 255;
    if (out < bytes.length) bytes[out++] = (triple >> 8) & 255;
    if (out < bytes.length) bytes[out++] = triple & 255;
  }
  return bytes;
}
