/**
 * Test helper (never imported by app code): an in-memory stand-in for the API server, reached
 * through a FetchLike. Routes are registered per test (and by later helpers that model notes,
 * folders and the change feed); every answer carries a `Date` header from the server's own clock,
 * which may differ from the device's. Every request is recorded for assertions.
 */
import type { FetchLike, FetchResponse } from "./api";

export interface FakeRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: unknown;
}

export interface FakeReply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export type FakeHandler = (
  req: FakeRequest,
  params: Record<string, string>,
) => FakeReply | Promise<FakeReply>;

interface Route {
  method: string;
  pattern: RegExp;
  names: string[];
  handler: FakeHandler;
}

export class FakeServer {
  readonly requests: FakeRequest[] = [];
  /** The server's clock (UTC ms); answers carry it in the Date header. */
  now: () => number = () => Date.now();
  /** When set, the next fetch rejects (a network drop) and the flag clears. */
  dropNext = false;
  /** When false, answers carry no Date header (some proxies strip it). */
  sendDate = true;
  /** When set, the next request is handled and then its answer is lost (the flag clears). */
  dropAnswerNext = false;
  private readonly routes: Route[] = [];

  /** Registers a handler; `:name` segments become params. Later registrations win. */
  on(method: string, path: string, handler: FakeHandler): this {
    const names: string[] = [];
    const pattern = new RegExp(
      "^" +
        path.replace(/:[a-z_]+/g, (m) => {
          names.push(m.slice(1));
          return "([^/]+)";
        }) +
        "$",
    );
    this.routes.unshift({ method, pattern, names, handler });
    return this;
  }

  readonly fetch: FetchLike = async (url, init) => {
    if (this.dropNext) {
      this.dropNext = false;
      throw new TypeError("Network request failed");
    }
    const u = new URL(url);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers)) headers[k.toLowerCase()] = v;
    const req: FakeRequest = {
      method: init.method,
      path: u.pathname,
      query: u.searchParams,
      headers,
      body: init.body === undefined ? undefined : (JSON.parse(init.body) as unknown),
    };
    this.requests.push(req);
    let reply: FakeReply = {
      status: 404,
      body: { error: { code: "forbidden_or_missing", message: "Not found." } },
    };
    for (const r of this.routes) {
      if (r.method !== req.method) continue;
      const m = r.pattern.exec(req.path);
      if (!m) continue;
      const params: Record<string, string> = {};
      r.names.forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1] ?? "")));
      reply = await r.handler(req, params);
      break;
    }
    if (this.dropAnswerNext) {
      this.dropAnswerNext = false;
      throw new TypeError("Network request failed");
    }
    return response(reply, this.sendDate ? this.now() : null);
  };
}

function response(reply: FakeReply, serverNow: number | null): FetchResponse {
  const headers: Record<string, string> = {};
  if (serverNow !== null) headers["date"] = new Date(serverNow).toUTCString();
  for (const [k, v] of Object.entries(reply.headers ?? {})) headers[k.toLowerCase()] = v;
  const text = reply.body === undefined ? "" : JSON.stringify(reply.body);
  return {
    status: reply.status,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    text: () => Promise.resolve(text),
  };
}

/** An error answer in the server's shape. */
export function errorReply(
  status: number,
  code: string,
  headers?: Record<string, string>,
): FakeReply {
  return { status, body: { error: { code, message: code } }, headers };
}

/** Access tokens live 15 minutes of server time, like the real server's. */
export const FAKE_ACCESS_MS = 15 * 60 * 1000;

interface FakeSession {
  userId: string;
  refresh: string;
  ended: boolean;
}

/**
 * The auth routes of the server (login, refresh with rotation, logout, logout everywhere, change
 * password) for one or more users, and `authorize(req)` for other routes: the signed-in user's id,
 * or null for a 401. Access tokens expire by the server's clock.
 */
export class FakeAuth {
  private readonly users = new Map<string, { id: string; password: string }>();
  private readonly sessions = new Map<string, FakeSession>();
  private readonly access = new Map<string, { sid: string; expires: number }>();
  private n = 0;
  /** Access tokens refused once with 401 although still valid (as a server with another clock). */
  readonly refuseOnce = new Set<string>();

  constructor(private readonly server: FakeServer) {
    server.on("POST", "/v1/auth/login", (req) => {
      const b = req.body as { email?: string; password?: string };
      const u = this.users.get(String(b.email ?? "").toLowerCase());
      if (!u || u.password !== b.password) return errorReply(401, "unauthenticated");
      const sid = `s${++this.n}`;
      this.sessions.set(sid, { userId: u.id, refresh: "", ended: false });
      return {
        status: 200,
        body: { ...this.pair(sid), user: { id: u.id, email: b.email, username: null } },
      };
    });
    server.on("POST", "/v1/auth/refresh", (req) => {
      const token = (req.body as { refresh_token?: string }).refresh_token;
      for (const [sid, s] of this.sessions) {
        if (!s.ended && s.refresh === token) return { status: 200, body: this.pair(sid) };
      }
      return errorReply(401, "unauthenticated");
    });
    server.on("POST", "/v1/auth/logout", (req) => {
      const s = this.sessionOf(req);
      if (!s) return errorReply(401, "unauthenticated");
      s.ended = true;
      return { status: 204 };
    });
    server.on("POST", "/v1/auth/logout-all", (req) => {
      const s = this.sessionOf(req);
      if (!s) return errorReply(401, "unauthenticated");
      for (const other of this.sessions.values()) if (other.userId === s.userId) other.ended = true;
      return { status: 204 };
    });
    server.on("POST", "/v1/auth/password", (req) => {
      const s = this.sessionOf(req);
      if (!s) return errorReply(401, "unauthenticated");
      const b = req.body as { current_password?: string; new_password?: string };
      const u = [...this.users.values()].find((x) => x.id === s.userId)!;
      if (u.password !== b.current_password) return errorReply(403, "current_password_wrong");
      u.password = String(b.new_password);
      const sid = [...this.sessions].find(([, v]) => v === s)![0];
      for (const [id, other] of this.sessions)
        if (other.userId === s.userId && id !== sid) other.ended = true;
      return { status: 200, body: this.pair(sid) };
    });
    server.on("POST", "/v1/account/erase", (req) => {
      const s = this.sessionOf(req);
      if (!s) return errorReply(401, "unauthenticated");
      const b = req.body as { confirm_email?: string; password?: string };
      const entry = [...this.users.entries()].find(([, x]) => x.id === s.userId)!;
      if (String(b.confirm_email).toLowerCase() !== entry[0])
        return errorReply(400, "validation_failed");
      if (entry[1].password !== b.password) return errorReply(403, "current_password_wrong");
      this.users.delete(entry[0]);
      this.erased.push(entry[0]);
      for (const other of this.sessions.values()) if (other.userId === s.userId) other.ended = true;
      return { status: 204 };
    });
  }

  /** Emails of the accounts erased through POST /v1/account/erase. */
  readonly erased: string[] = [];

  addUser(email: string, password: string, id: string): void {
    this.users.set(email.toLowerCase(), { id, password });
  }

  /** Ends every session of a user (as a sign-out everywhere on another device). */
  endAll(userId: string): void {
    for (const s of this.sessions.values()) if (s.userId === userId) s.ended = true;
  }

  /** The user id behind the request's access token, or null (the route should answer 401). */
  authorize(req: FakeRequest): string | null {
    return this.sessionOf(req)?.userId ?? null;
  }

  private sessionOf(req: FakeRequest): FakeSession | null {
    const token = (req.headers["authorization"] ?? "").replace(/^Bearer /, "");
    if (this.refuseOnce.delete(token)) return null;
    const a = this.access.get(token);
    if (!a || a.expires <= this.server.now()) return null;
    const s = this.sessions.get(a.sid);
    return s && !s.ended ? s : null;
  }

  private pair(sid: string) {
    const s = this.sessions.get(sid)!;
    const access = `at${++this.n}`;
    const expires = this.server.now() + FAKE_ACCESS_MS;
    this.access.set(access, { sid, expires });
    s.refresh = `nr_${++this.n}`;
    return {
      access_token: access,
      access_expires_at: new Date(expires).toISOString(),
      refresh_token: s.refresh,
      refresh_expires_at: new Date(this.server.now() + 90 * 86_400_000).toISOString(),
    };
  }
}
