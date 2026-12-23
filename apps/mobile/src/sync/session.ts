/**
 * The session: sign-in with email and password, the access token (memory only) and the refresh
 * token (secure storage), refresh before expiry and on a 401, sign-out and sign-out everywhere.
 *
 * - The access token is refreshed when under 60 s are left, measured with api.serverNow() against
 *   the server's access_expires_at, so a device clock hours off still decides correctly once one
 *   answer has carried a Date header. Without one, a token just received is trusted for 30 s, so a
 *   wrong clock can never cause a refresh per request; the 401 path catches the rest.
 * - Concurrent callers share one refresh.
 * - A refresh the server refuses ends the session ("ended"): sync stops, local data stays, the
 *   user signs in again. A refresh that cannot reach the server changes nothing.
 * - Sign-out tells the server (best effort), then wipes the account's space and the keys.
 */
import { ApiError, parseServerTime, type ApiClient } from "./api";
import type { SecureStorage } from "./secure-storage";

export type SessionState = "signed_out" | "signed_in" | "ended";

/** The parts of LocalStore the session switches and wipes. */
export interface SessionStore {
  readonly space: string;
  useSpace(space: string): void;
  wipeSpace(space: string): void;
}

export class InvalidEmailError extends Error {
  constructor() {
    super("session: not an email address");
    this.name = "InvalidEmailError";
  }
}

const KEY_REFRESH = "session.refresh";
const KEY_USER = "session.user";
const KEY_EMAIL = "session.email";
const GUEST = "guest";
/** Refresh when less than this is left on the access token. */
const REFRESH_MARGIN_MS = 60_000;
/** A token just received is used for at least this long, whatever the clock says. */
const MIN_TRUST_MS = 30_000;

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface TokenPair {
  access_token: string;
  access_expires_at: string;
  refresh_token: string;
  refresh_expires_at: string;
}

/** What the server offers besides signing in with a password. */
export interface AuthOptions {
  signUp: boolean;
  passwordReset: boolean;
}

interface LoginResponse extends TokenPair {
  user: { id: string; email: string };
}

/** The space of an account. */
export function accountSpace(userId: string): string {
  return `user:${userId}`;
}

export class SessionManager {
  state: SessionState = "signed_out";
  userId: string | null = null;
  email: string | null = null;

  private readonly api: ApiClient;
  private readonly storage: SecureStorage;
  private readonly store: SessionStore;
  private readonly deviceNow: () => number;
  private readonly listeners = new Set<() => void>();
  private access: { token: string; expiresAt: number; receivedAt: number } | null = null;
  private refreshing: Promise<boolean> | null = null;

  constructor(o: {
    api: ApiClient;
    storage: SecureStorage;
    store: SessionStore;
    now?: () => number;
  }) {
    this.api = o.api;
    this.storage = o.storage;
    this.store = o.store;
    this.deviceNow = o.now ?? (() => o.api.serverNow() - o.api.clockOffsetMs);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const l of [...this.listeners]) {
      try {
        l();
      } catch (error) {
        console.warn(`session: a listener failed: ${error instanceof Error ? error.name : ""}`);
      }
    }
  }

  /** Picks up the session stored on this device (app start). */
  async restore(): Promise<void> {
    const [refresh, user, email] = await Promise.all([
      this.storage.get(KEY_REFRESH),
      this.storage.get(KEY_USER),
      this.storage.get(KEY_EMAIL),
    ]);
    if (!user) {
      this.state = "signed_out";
      this.store.useSpace(GUEST);
    } else {
      this.userId = user;
      this.email = email;
      this.state = refresh ? "signed_in" : "ended";
      this.store.useSpace(accountSpace(user));
    }
    this.notify();
  }

  async signIn(email: string, password: string): Promise<void> {
    const clean = email.trim();
    if (!EMAIL_SHAPE.test(clean)) throw new InvalidEmailError();
    const res = await this.api.request<LoginResponse>("POST", "/v1/auth/login", {
      body: { email: clean, password },
      auth: false,
    });
    await this.adopt(res, clean);
  }

  /**
   * Creates an account with a team invitation code and signs in with it (the server checks its
   * account limit and uses up the code in one step). Errors: ApiError 404 invitation_invalid,
   * 409 account_limit_reached or account_exists (the code stays valid), 400 for a weak password.
   */
  async acceptInvitation(code: string, email: string, password: string): Promise<void> {
    const clean = email.trim();
    if (!EMAIL_SHAPE.test(clean)) throw new InvalidEmailError();
    const res = await this.api.request<LoginResponse>("POST", "/v1/invitations/accept", {
      body: { code: code.trim(), email: clean, password },
      auth: false,
    });
    await this.adopt(res, clean);
  }

  /**
   * What to offer on the sign-in page. A server without the route (an older one) or out of reach
   * offers neither, so the page shows only what is known to work.
   */
  async authOptions(): Promise<AuthOptions> {
    try {
      const o = await this.api.request<{ sign_up: boolean; password_reset: boolean }>(
        "GET",
        "/v1/auth/options",
        { auth: false },
      );
      return { signUp: o.sign_up === true, passwordReset: o.password_reset === true };
    } catch {
      return { signUp: false, passwordReset: false };
    }
  }

  /**
   * Asks for the email with a link that opens an account ("sign-up") or changes a password
   * ("reset"). The server answers the same whether or not the address has an account. Errors:
   * ApiError 409 account_limit_reached (sign-up on a full server), 429 after too many.
   */
  async requestEmailLink(
    kind: "sign-up" | "reset",
    email: string,
    language: "vi" | "en",
  ): Promise<void> {
    const clean = email.trim();
    if (!EMAIL_SHAPE.test(clean)) throw new InvalidEmailError();
    await this.api.request("POST", `/v1/auth/${kind}`, {
      body: { email: clean, language },
      auth: false,
    });
  }

  /** Creates the account of a sign-up link and signs in. ApiError 404 email_link_invalid. */
  async confirmSignUp(token: string, password: string): Promise<void> {
    const res = await this.api.request<LoginResponse>("POST", "/v1/auth/sign-up/confirm", {
      body: { token, password },
      auth: false,
    });
    await this.adopt(res, res.user.email);
  }

  /**
   * Sets a new password with a reset link; the server ends every session of the account. When it is
   * the account of this device, its session ends here too. ApiError 404 email_link_invalid.
   */
  async confirmReset(token: string, password: string): Promise<void> {
    await this.api.request("POST", "/v1/auth/reset/confirm", {
      body: { token, password },
      auth: false,
    });
    if (this.state === "signed_in") await this.refresh().catch(() => false);
  }

  /**
   * Google sign-in (P11), step 1: the Google page to open for this PKCE challenge. Errors: ApiError
   * 404 when the server has no Google sign-in, 400 when it does not accept the app's redirect.
   */
  async googleStart(redirectUri: string, challenge: string): Promise<string> {
    const res = await this.api.request<{ authorization_url: string }>(
      "POST",
      "/v1/auth/google/start",
      {
        body: { redirect_uri: redirectUri, code_challenge: challenge },
        auth: false,
      },
    );
    return res.authorization_url;
  }

  /** Google sign-in, step 2: trades the one-time code and the PKCE verifier for a session. */
  async signInWithGoogle(code: string, verifier: string): Promise<void> {
    const res = await this.api.request<LoginResponse>("POST", "/v1/auth/exchange", {
      body: { code, code_verifier: verifier },
      auth: false,
    });
    await this.adopt(res, res.user.email);
  }

  /** Linking Google to this account (P11): the password is asked again by the server. */
  async googleLinkStart(redirectUri: string, challenge: string, password: string): Promise<string> {
    const res = await this.api.request<{ authorization_url: string }>(
      "POST",
      "/v1/auth/google/link/start",
      { body: { redirect_uri: redirectUri, code_challenge: challenge, password } },
    );
    return res.authorization_url;
  }

  async googleLinkComplete(code: string, verifier: string): Promise<void> {
    await this.api.request("POST", "/v1/auth/google/link/complete", {
      body: { code, code_verifier: verifier },
    });
  }

  /** Keeps a fresh sign-in's tokens and switches the store to the account's space. */
  private async adopt(res: LoginResponse, clean: string): Promise<void> {
    await this.keep(res);
    await Promise.all([
      this.storage.set(KEY_USER, res.user.id),
      this.storage.set(KEY_EMAIL, clean),
    ]);
    this.userId = res.user.id;
    this.email = clean;
    this.state = "signed_in";
    this.store.useSpace(accountSpace(res.user.id));
    this.notify();
  }

  /** The access token to send, refreshed first when it is about to expire; null when signed out. */
  async accessToken(): Promise<string | null> {
    if (this.state !== "signed_in") return null;
    const a = this.access;
    if (a) {
      const fresh = this.deviceNow() - a.receivedAt < MIN_TRUST_MS;
      if (fresh || a.expiresAt - this.api.serverNow() >= REFRESH_MARGIN_MS) return a.token;
    }
    if (!(await this.refresh())) return null;
    return this.access?.token ?? null;
  }

  /**
   * Trades the refresh token for a new pair. True on success; false when the server refused it
   * (the session is over: state becomes "ended"). Network and server errors are thrown and change
   * nothing. Concurrent calls share one request.
   */
  refresh(): Promise<boolean> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<boolean> {
    if (this.state !== "signed_in") return false;
    const token = await this.storage.get(KEY_REFRESH);
    if (!token) {
      await this.end();
      return false;
    }
    let pair: TokenPair;
    try {
      pair = await this.api.request<TokenPair>("POST", "/v1/auth/refresh", {
        body: { refresh_token: token },
        auth: false,
      });
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 400)) {
        await this.end();
        return false;
      }
      throw error;
    }
    await this.keep(pair);
    return true;
  }

  /** The session ended on the server: stop, keep local data, ask to sign in again. */
  private async end(): Promise<void> {
    this.access = null;
    this.state = "ended";
    await this.storage.remove(KEY_REFRESH);
    this.notify();
  }

  private async keep(pair: TokenPair): Promise<void> {
    this.access = {
      token: pair.access_token,
      expiresAt: parseServerTime(pair.access_expires_at),
      receivedAt: this.deviceNow(),
    };
    await this.storage.set(KEY_REFRESH, pair.refresh_token);
  }

  /** Signs this device out: tells the server (best effort), wipes the account's data and keys. */
  async signOut(): Promise<void> {
    if (this.state === "signed_in") {
      try {
        await this.api.request("POST", "/v1/auth/logout");
      } catch {
        // Unreachable or already ended: the local sign-out goes ahead; the token dies with its
        // session on the server (90 days unused at the latest).
      }
    }
    await this.forget();
  }

  /** Ends every session of the account (needs the server), then signs this device out. */
  async signOutEverywhere(): Promise<void> {
    await this.api.request("POST", "/v1/auth/logout-all");
    await this.forget();
  }

  /** Changes the password; the server ends the other sessions and returns this one's new pair.
   * A wrong current password is ApiError 403 current_password_wrong (the session stays). */
  async changePassword(current: string, next: string): Promise<void> {
    const pair = await this.api.request<TokenPair>("POST", "/v1/auth/password", {
      body: { current_password: current, new_password: next },
    });
    await this.keep(pair);
  }

  /**
   * Deletes the account on the server for good (its notes, tasks, devices, everything), then wipes
   * this device. The email is typed again and the password given, so a stray tap cannot do it. A wrong
   * password is ApiError 403 current_password_wrong and nothing is deleted.
   */
  async eraseAccount(email: string, password: string): Promise<void> {
    await this.api.request("POST", "/v1/account/erase", {
      body: { confirm_email: email, password },
    });
    await this.forget();
  }

  private async forget(): Promise<void> {
    const user = this.userId;
    this.access = null;
    if (user) this.store.wipeSpace(accountSpace(user));
    this.store.useSpace(GUEST);
    await Promise.all([KEY_REFRESH, KEY_USER, KEY_EMAIL].map((k) => this.storage.remove(k)));
    this.userId = null;
    this.email = null;
    this.state = "signed_out";
    this.notify();
  }
}
