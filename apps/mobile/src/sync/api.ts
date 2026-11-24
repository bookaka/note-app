/**
 * The API client: one place that talks HTTP to the server. It adds the client headers and the
 * access token, refreshes once on a 401 and repeats the request once, maps answers to typed errors,
 * and estimates the device clock's offset from the server's `Date` header (used only for token
 * expiry decisions; ordering never uses the device clock).
 *
 * Times: the server sends RFC 3339 times in UTC ("Z"); parseServerTime turns them into UTC
 * milliseconds and refuses a time without a zone. Nothing here stores local time.
 */

export interface FetchResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<FetchResponse>;

export interface ApiClientOptions {
  /** The server address, e.g. https://notes.example.com (no trailing slash needed). */
  baseUrl: string;
  fetch: FetchLike;
  clientVersion: string;
  platform: string;
  /** The current access token, or null when signed out. */
  accessToken: () => Promise<string | null>;
  /** Called on a 401: refresh the session; true when a new access token is ready. */
  onUnauthorized: () => Promise<boolean>;
  /** Development builds only: allow http:// addresses. */
  allowHttp: boolean;
  /** The device clock (UTC ms); tests pass a fixed one. */
  now?: () => number;
}

/** An error answer from the server. `code` is the contract's error code ("unknown" if absent). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** For 429: how long to wait before trying again. */
    readonly retryAfterMs: number | null = null,
  ) {
    super(`api: ${status} ${code}`);
    this.name = "ApiError";
  }
}

/** The request never got an answer (offline, DNS, TLS, connection reset). */
export class NetworkError extends Error {
  constructor() {
    super("api: network error");
    this.name = "NetworkError";
  }
}

/** The server needs a newer app (426). */
export class UpgradeRequiredError extends Error {
  constructor() {
    super("api: upgrade required");
    this.name = "UpgradeRequiredError";
  }
}

/** The session is over: the refresh failed, or the server still says 401 after it. */
export class SessionEndedError extends Error {
  constructor() {
    super("api: session ended");
    this.name = "SessionEndedError";
  }
}

/** The server address is not https:// (refused in release builds). */
export class InsecureServerError extends Error {
  constructor() {
    super("api: the server address must use https");
    this.name = "InsecureServerError";
  }
}

/** How many recent `Date` samples the clock offset is the median of. */
const OFFSET_SAMPLES = 5;

export class ApiClient {
  private readonly o: ApiClientOptions;
  private readonly now: () => number;
  private readonly samples: number[] = [];
  private offset = 0;

  constructor(o: ApiClientOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  /** The server address requests go to. */
  get baseUrl(): string {
    return this.o.baseUrl;
  }

  /** The client headers every request carries (for transfers made outside request(), P6). */
  clientHeaders(): Record<string, string> {
    return { "X-Client-Version": this.o.clientVersion, "X-Client-Platform": this.o.platform };
  }

  /** Whether this address may be used (https, or http in development builds). */
  allows(url: string): boolean {
    return /^https:\/\//i.test(url) || (this.o.allowHttp && /^http:\/\//i.test(url));
  }

  /** Points the client at another server (development builds: the editable address). */
  setBaseUrl(url: string): void {
    this.o.baseUrl = url;
  }

  /** The server clock minus the device clock, from recent answers (0 until known). */
  get clockOffsetMs(): number {
    return this.offset;
  }

  /** The server's time now, estimated (UTC ms). */
  serverNow(): number {
    return this.now() + this.offset;
  }

  async request<T>(
    method: string,
    path: string,
    o: { body?: unknown; idempotencyKey?: string; auth?: boolean } = {},
  ): Promise<T> {
    const base = this.o.baseUrl.replace(/\/+$/, "");
    if (!/^https:\/\//i.test(base) && !(this.o.allowHttp && /^http:\/\//i.test(base))) {
      throw new InsecureServerError();
    }
    const auth = o.auth ?? true;
    let res = await this.send(base + path, method, o, auth);
    if (res.status === 401 && auth) {
      if (!(await this.o.onUnauthorized())) throw new SessionEndedError();
      res = await this.send(base + path, method, o, auth);
      if (res.status === 401) throw new SessionEndedError();
    }
    const text = await res.text();
    if (res.status === 426) throw new UpgradeRequiredError();
    if (res.status >= 200 && res.status < 300) {
      return (text === "" ? undefined : JSON.parse(text)) as T;
    }
    let retryAfterMs: number | null = null;
    if (res.status === 429) {
      const seconds = Number(res.headers.get("retry-after"));
      retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
    }
    throw new ApiError(res.status, errorCode(text), retryAfterMs);
  }

  private async send(
    url: string,
    method: string,
    o: { body?: unknown; idempotencyKey?: string },
    auth: boolean,
  ): Promise<FetchResponse> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Client-Version": this.o.clientVersion,
      "X-Client-Platform": this.o.platform,
    };
    if (o.body !== undefined) headers["Content-Type"] = "application/json";
    if (o.idempotencyKey) headers["Idempotency-Key"] = o.idempotencyKey;
    if (auth) {
      const token = await this.o.accessToken();
      if (token) headers["Authorization"] = `Bearer ${token}`;
    }
    let res: FetchResponse;
    try {
      res = await this.o.fetch(url, {
        method,
        headers,
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
      });
    } catch {
      throw new NetworkError();
    }
    this.sampleClock(res.headers.get("date"));
    return res;
  }

  private sampleClock(date: string | null): void {
    const server = date ? Date.parse(date) : NaN;
    if (!Number.isFinite(server)) return;
    this.samples.push(server - this.now());
    if (this.samples.length > OFFSET_SAMPLES) this.samples.shift();
    const sorted = [...this.samples].sort((a, b) => a - b);
    this.offset = sorted[Math.floor(sorted.length / 2)] ?? 0;
  }
}

function errorCode(text: string): string {
  try {
    const body = JSON.parse(text) as { error?: { code?: unknown } } | null;
    const code = body?.error?.code;
    return typeof code === "string" && code !== "" ? code : "unknown";
  } catch {
    return "unknown";
  }
}

const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

/** A server time (RFC 3339 with "Z" or an offset) as UTC milliseconds. Throws on anything else. */
export function parseServerTime(s: string): number {
  const ms = ZONED.test(s) ? Date.parse(s) : NaN;
  if (!Number.isFinite(ms)) throw new Error(`api: not a zoned time: ${JSON.stringify(s)}`);
  return ms;
}
