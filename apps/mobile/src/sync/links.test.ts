import { describe, expect, it } from "vitest";
import { ApiError, type ApiClient } from "./api";
import { LinksClient, linkAddress } from "./links";

const link = { token: "t".repeat(43), created_at: "2026-11-26T10:00:00Z" };

function client(answer: (method: string, path: string, o?: { auth?: boolean }) => unknown) {
  const calls: [string, string, boolean | undefined][] = [];
  const api = {
    request: (method: string, path: string, o?: { auth?: boolean }) => {
      calls.push([method, path, o?.auth]);
      const r = answer(method, path, o);
      return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
    },
  } as unknown as ApiClient;
  return { links: new LinksClient(api), calls };
}

describe("note links", () => {
  it("has no link until one is made (404 is null, not an error)", async () => {
    const { links } = client(() => new ApiError(404, "forbidden_or_missing"));
    expect(await links.get("n1")).toBeNull();
  });

  it("makes and turns off the link by the note's id", async () => {
    const { links, calls } = client((m) => (m === "DELETE" ? undefined : link));
    expect(await links.create("n 1")).toEqual(link);
    await links.remove("n 1");
    expect(calls).toEqual([
      ["POST", "/v1/notes/n%201/link", undefined],
      ["DELETE", "/v1/notes/n%201/link", undefined],
    ]);
  });

  it("opens a link without signing in, and a dead link is null", async () => {
    const ok = client(() => ({ title: "T", markdown: "x", updated_at: "z" }));
    expect((await ok.links.open("tok"))?.title).toBe("T");
    expect(ok.calls[0]).toEqual(["GET", "/v1/public/notes/tok", false]);
    const gone = client(() => new ApiError(404, "forbidden_or_missing"));
    expect(await gone.links.open("tok")).toBeNull();
  });

  it("other errors are not hidden", async () => {
    const { links } = client(() => new ApiError(500, "internal"));
    await expect(links.get("n")).rejects.toBeInstanceOf(ApiError);
  });

  it("the address is the server's, or this page's, or none", () => {
    expect(linkAddress({ ...link, url: "https://n.test/#/s/x" })).toBe("https://n.test/#/s/x");
    expect(linkAddress(link, "https://web.test/")).toBe(`https://web.test/#/s/${link.token}`);
    expect(linkAddress(link)).toBeNull();
  });
});
