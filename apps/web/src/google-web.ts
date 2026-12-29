/**
 * Google sign-in in the browser, over the server's own Google flow (the same one the app uses): a
 * PKCE pair is made here, the browser goes to the Google page the server names, and comes back to
 * this page's address with a one-time code in the query, which is traded together with the
 * verifier. The verifier waits in sessionStorage (this tab only) while the person is at Google.
 * The server must list this page's address in OAUTH_ALLOWED_REDIRECTS.
 */
import {
  base64Url,
  makePkce,
  parseGoogleReturn,
  type GoogleReturn,
} from "../../mobile/src/sync/google";

const KEY = "note.google";

/** The address Google's answer comes back to: the page itself, at the root. */
export const webRedirect = () => `${location.origin}/`;

export async function newPkce() {
  return makePkce(
    (n) => crypto.getRandomValues(new Uint8Array(n)),
    async (text) =>
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
  );
}

export function rememberVerifier(verifier: string): void {
  sessionStorage.setItem(KEY, verifier);
}

/**
 * If this page was opened by the return from Google, the answer and the verifier it belongs to
 * (and the address is cleaned); otherwise null.
 */
export function takeGoogleReturn(): { back: GoogleReturn; verifier: string } | null {
  const verifier = sessionStorage.getItem(KEY);
  if (!verifier || !location.search) return null;
  const back = parseGoogleReturn(webRedirect() + location.search, webRedirect());
  sessionStorage.removeItem(KEY);
  history.replaceState(null, "", location.pathname + location.hash);
  return { back, verifier };
}

export { base64Url };
