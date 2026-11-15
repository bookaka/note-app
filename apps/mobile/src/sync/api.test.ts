import { describe, expect, it } from "vitest";
import {
  ApiClient,
  ApiError,
  InsecureServerError,
  NetworkError,
  SessionEndedError,
  UpgradeRequiredError,
  parseServerTime,
} from "./api";
import { FakeServer, errorReply } from "./fake-server";

const DEVICE_NOW = Date.UTC(2026, 10, 15, 3, 0, 0);

function client(server: FakeServer, o: Partial<ConstructorParameters<typeof ApiClient>[0]> = {}) {
  let token: string | null = "access-1";
  const calls = { unauthorized: 0 };
  const api = new ApiClient({
    baseUrl: "https://api.example.test",
    fetch: server.fetch,
    clientVersion: "1.2.3",
    platform: "android",
    accessToken: () => Promise.resolve(token),
    onUnauthorized: () => {
      calls.unauthorized++;
      token = "access-2";
      return Promise.resolve(true);
    },
    allowHttp: false,
    now: () => DEVICE_NOW,
    ...o,
  });
  return { api, calls };
}

describe("ApiClient", () => {
  it("sends the token, the client headers and the Idempotency-Key", async () => {
    const server = new FakeServer();
    server.on("POST", "/v1/notes", (req) => ({ status: 201, body: { echo: req.body } }));
    const { api } = client(server);
    const out = await api.request<{ echo: unknown }>("POST", "/v1/notes", {
      body: { id: "n1" },
      idempotencyKey: "k-1",
    });
    expect(out.echo).toEqual({ id: "n1" });
    const h = server.requests[0]!.headers;
    expect(h["authorization"]).toBe("Bearer access-1");
    expect(h["x-client-version"]).toBe("1.2.3");
    expect(h["x-client-platform"]).toBe("android");
    expect(h["idempotency-key"]).toBe("k-1");
    expect(h["content-type"]).toBe("application/json");
  });

  it("sends no Authorization when auth is false", async () => {
    const server = new FakeServer();
    server.on("POST", "/v1/auth/login", () => ({ status: 200, body: {} }));
    const { api } = client(server);
    await api.request("POST", "/v1/auth/login", { body: {}, auth: false });
    expect(server.requests[0]!.headers["authorization"]).toBeUndefined();
  });

  it("refuses an http:// server before any request when allowHttp is false", async () => {
    const server = new FakeServer();
    const { api } = client(server, { baseUrl: "http://api.example.test" });
    await expect(api.request("GET", "/v1/notes")).rejects.toBeInstanceOf(InsecureServerError);
    expect(server.requests).toHaveLength(0);
    const dev = client(server, { baseUrl: "http://10.0.2.2:8080", allowHttp: true }).api;
    server.on("GET", "/health", () => ({ status: 200, body: { ok: true } }));
    await expect(dev.request("GET", "/health", { auth: false })).resolves.toEqual({ ok: true });
  });

  it("on 401 refreshes once and repeats the request once", async () => {
    const server = new FakeServer();
    server.on("GET", "/v1/notes", (req) =>
      req.headers["authorization"] === "Bearer access-2"
        ? { status: 200, body: { items: [] } }
        : errorReply(401, "unauthenticated"),
    );
    const { api, calls } = client(server);
    await expect(api.request("GET", "/v1/notes")).resolves.toEqual({ items: [] });
    expect(calls.unauthorized).toBe(1);
    expect(server.requests).toHaveLength(2);
  });

  it("a second 401 ends the session", async () => {
    const server = new FakeServer();
    server.on("GET", "/v1/notes", () => errorReply(401, "unauthenticated"));
    const { api, calls } = client(server);
    await expect(api.request("GET", "/v1/notes")).rejects.toBeInstanceOf(SessionEndedError);
    expect(calls.unauthorized).toBe(1);
    expect(server.requests).toHaveLength(2);
  });

  it("a refresh that fails ends the session without repeating", async () => {
    const server = new FakeServer();
    server.on("GET", "/v1/notes", () => errorReply(401, "unauthenticated"));
    const { api } = client(server, { onUnauthorized: () => Promise.resolve(false) });
    await expect(api.request("GET", "/v1/notes")).rejects.toBeInstanceOf(SessionEndedError);
    expect(server.requests).toHaveLength(1);
  });

  it("426 is UpgradeRequiredError", async () => {
    const server = new FakeServer();
    server.on("GET", "/v1/notes", () => errorReply(426, "upgrade_required"));
    await expect(client(server).api.request("GET", "/v1/notes")).rejects.toBeInstanceOf(
      UpgradeRequiredError,
    );
  });

  it("a fetch that rejects is NetworkError", async () => {
    const server = new FakeServer();
    server.dropNext = true;
    await expect(client(server).api.request("GET", "/v1/notes")).rejects.toBeInstanceOf(
      NetworkError,
    );
  });

  it("429 exposes retryAfterMs; error bodies map to ApiError.code", async () => {
    const server = new FakeServer();
    server.on("POST", "/v1/auth/login", () =>
      errorReply(429, "rate_limited", { "Retry-After": "7" }),
    );
    server.on("PATCH", "/v1/folders/:id", () => errorReply(409, "folder_cycle"));
    server.on("GET", "/v1/broken", () => ({ status: 500, body: "not json at all" }));
    const { api } = client(server);
    const limited = await api
      .request("POST", "/v1/auth/login", { auth: false })
      .catch((e: unknown) => e);
    expect(limited).toBeInstanceOf(ApiError);
    expect((limited as ApiError).status).toBe(429);
    expect((limited as ApiError).retryAfterMs).toBe(7000);
    const cycle = await api
      .request("PATCH", "/v1/folders/f1", { body: {} })
      .catch((e: unknown) => e);
    expect(cycle).toMatchObject({ status: 409, code: "folder_cycle" });
    const broken = await api.request("GET", "/v1/broken").catch((e: unknown) => e);
    expect(broken).toMatchObject({ status: 500, code: "unknown" });
  });

  it("a 403 current_password_wrong is an ApiError, not a session end", async () => {
    const server = new FakeServer();
    server.on("POST", "/v1/auth/password", () => errorReply(403, "current_password_wrong"));
    const { api, calls } = client(server);
    const err = await api
      .request("POST", "/v1/auth/password", { body: {} })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 403, code: "current_password_wrong" });
    expect(calls.unauthorized).toBe(0);
  });

  it("204 resolves to undefined", async () => {
    const server = new FakeServer();
    server.on("DELETE", "/v1/notes/:id/permanent", () => ({ status: 204 }));
    await expect(
      client(server).api.request("DELETE", "/v1/notes/n1/permanent"),
    ).resolves.toBeUndefined();
  });

  it("clockOffsetMs follows a Date header 3 h ahead; serverNow adds it", async () => {
    const server = new FakeServer();
    server.now = () => DEVICE_NOW + 3 * 3600_000;
    server.on("GET", "/health", () => ({ status: 200, body: {} }));
    const { api } = client(server);
    expect(api.clockOffsetMs).toBe(0);
    expect(api.serverNow()).toBe(DEVICE_NOW);
    await api.request("GET", "/health", { auth: false });
    expect(api.clockOffsetMs).toBe(3 * 3600_000);
    expect(api.serverNow()).toBe(DEVICE_NOW + 3 * 3600_000);
    // One odd answer does not move the estimate much (median of the recent answers).
    for (let i = 0; i < 3; i++) await api.request("GET", "/health", { auth: false });
    server.now = () => DEVICE_NOW;
    await api.request("GET", "/health", { auth: false });
    expect(api.clockOffsetMs).toBe(3 * 3600_000);
  });
});

describe("parseServerTime", () => {
  it("reads RFC 3339 UTC times", () => {
    expect(parseServerTime("2026-11-15T03:00:00Z")).toBe(Date.UTC(2026, 10, 15, 3));
    expect(parseServerTime("2026-11-15T03:00:00.250Z")).toBe(Date.UTC(2026, 10, 15, 3) + 250);
    expect(parseServerTime("2026-11-15T10:00:00+07:00")).toBe(Date.UTC(2026, 10, 15, 3));
  });

  it("throws on a time without a zone, or not a time", () => {
    expect(() => parseServerTime("2026-11-15T03:00:00")).toThrow();
    expect(() => parseServerTime("2026-11-15")).toThrow();
    expect(() => parseServerTime("soon")).toThrow();
  });
});
