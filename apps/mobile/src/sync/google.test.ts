import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GOOGLE_REDIRECT, makePkce, parseGoogleReturn } from "./google";

describe("Google sign-in in the app (P11)", () => {
  it("makes a PKCE pair the server accepts (43-character S256 challenge of the verifier)", async () => {
    const p = await makePkce(
      (n) => new Uint8Array(randomBytes(n)),
      (t) => Promise.resolve(new Uint8Array(createHash("sha256").update(t).digest())),
    );
    expect(p.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.challenge).toBe(createHash("sha256").update(p.verifier).digest("base64url"));
  });

  it("reads the redirect", () => {
    expect(parseGoogleReturn(`${GOOGLE_REDIRECT}?code=abc%2B1`)).toEqual({
      kind: "code",
      code: "abc+1",
    });
    expect(parseGoogleReturn(`${GOOGLE_REDIRECT}?link_code=l1`)).toEqual({
      kind: "link",
      code: "l1",
    });
    expect(parseGoogleReturn(`${GOOGLE_REDIRECT}?error=sign_in_refused`)).toEqual({
      kind: "error",
      error: "sign_in_refused",
    });
    expect(parseGoogleReturn(null)).toEqual({ kind: "cancel" });
    expect(parseGoogleReturn(`${GOOGLE_REDIRECT}x?code=1`)).toEqual({ kind: "cancel" });
    expect(parseGoogleReturn("https://evil.test/auth/google?code=x")).toEqual({ kind: "cancel" });
  });

  it("reads the web page's own redirect when it is given", () => {
    const web = "https://calmnote.me/";
    expect(parseGoogleReturn(`${web}?code=c1`, web)).toEqual({ kind: "code", code: "c1" });
    expect(parseGoogleReturn(`${web}?error=sign_in_refused`, web)).toEqual({
      kind: "error",
      error: "sign_in_refused",
    });
    expect(parseGoogleReturn(`${web}?code=c1`)).toEqual({ kind: "cancel" });
    expect(parseGoogleReturn("https://evil.test/?code=x", web)).toEqual({ kind: "cancel" });
  });
});
