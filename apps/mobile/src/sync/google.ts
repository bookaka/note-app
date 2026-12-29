/**
 * Google sign-in in the app (P11), over the server's own Google flow (the server holds the Google
 * client; the app never sees Google tokens). The app makes a PKCE pair, asks the server for the
 * Google page, opens it in the system browser, and gets back to its redirect address with a
 * one-time code, which it trades together with the verifier. A code stolen from the redirect is
 * useless without the verifier, which never leaves the app.
 */

/** The app's redirect address; the server must list it in OAUTH_ALLOWED_REDIRECTS. */
export const GOOGLE_REDIRECT = "calmnote://auth/google";

export interface Pkce {
  verifier: string;
  challenge: string;
}

export function base64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A PKCE pair: 32 random bytes as the verifier (43 characters), its SHA-256 as the challenge. */
export async function makePkce(
  random: (n: number) => Uint8Array,
  sha256: (text: string) => Promise<Uint8Array>,
): Promise<Pkce> {
  const verifier = base64Url(random(32));
  return { verifier, challenge: base64Url(await sha256(verifier)) };
}

export type GoogleReturn =
  | { kind: "code"; code: string }
  | { kind: "link"; code: string }
  | { kind: "error"; error: string }
  | { kind: "cancel" };

/**
 * Reads the address the browser came back with. Only the expected redirect is accepted: the app's
 * own by default, or the one given (the web page passes its own address).
 */
export function parseGoogleReturn(
  url: string | null,
  redirect: string = GOOGLE_REDIRECT,
): GoogleReturn {
  if (!url || !(url === redirect || url.startsWith(`${redirect}?`))) {
    return { kind: "cancel" };
  }
  const query = url.slice(redirect.length).replace(/^\?/, "").split("#")[0] ?? "";
  const params = new Map<string, string>();
  for (const part of query.split("&")) {
    const [k, v = ""] = part.split("=");
    if (!k) continue;
    try {
      params.set(decodeURIComponent(k), decodeURIComponent(v.replace(/\+/g, " ")));
    } catch {
      return { kind: "error", error: "sign_in_failed" };
    }
  }
  const code = params.get("code");
  if (code) return { kind: "code", code };
  const link = params.get("link_code");
  if (link) return { kind: "link", code: link };
  return { kind: "error", error: params.get("error") || "sign_in_failed" };
}
