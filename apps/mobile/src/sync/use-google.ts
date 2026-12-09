/**
 * Running the Google flow on the phone (P11): PKCE with expo-crypto, the Google page in the
 * system's browser session (expo-web-browser), which closes itself on the app's redirect.
 */
import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import {
  GOOGLE_REDIRECT,
  makePkce,
  parseGoogleReturn,
  type GoogleReturn,
  type Pkce,
} from "./google";

export function newPkce(): Promise<Pkce> {
  return makePkce(
    (n) => Crypto.getRandomBytes(n),
    async (text) => {
      const b64 = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text, {
        encoding: Crypto.CryptoEncoding.BASE64,
      });
      return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    },
  );
}

/** Opens the Google page and waits for the browser to come back to the app. */
export async function runGoogle(authorizationUrl: string): Promise<GoogleReturn> {
  const r = await WebBrowser.openAuthSessionAsync(authorizationUrl, GOOGLE_REDIRECT);
  return r.type === "success" ? parseGoogleReturn(r.url) : { kind: "cancel" };
}
