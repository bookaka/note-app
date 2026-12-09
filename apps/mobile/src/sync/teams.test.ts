import { describe, expect, it } from "vitest";
import { errorKey } from "../errors";
import { LocalStore } from "../store";
import { openNodeDb } from "../store/node-db";
import { ApiClient, ApiError, NetworkError } from "./api";
import { FakeAuth, FakeServer, errorReply } from "./fake-server";
import { MemoryStorage } from "./secure-storage";
import { InvalidEmailError, SessionManager, accountSpace } from "./session";
import { TeamsClient, cleanTeamName, extractCode } from "./teams";

const CODE = "ni_" + "A".repeat(43);
const TEAM = "22222222-2222-4222-8222-222222222222";
const ALICE = "11111111-1111-4111-8111-111111111111";
const NEW_USER = "33333333-3333-4333-8333-333333333333";

function setup() {
  const server = new FakeServer();
  const auth = new FakeAuth(server);
  auth.addUser("alice@example.test", "correct horse battery", ALICE);
  const store = new LocalStore(openNodeDb());
  const ref: { session?: SessionManager } = {};
  const api = new ApiClient({
    baseUrl: "https://api.example.test",
    fetch: server.fetch,
    clientVersion: "1.0.0",
    platform: "android",
    accessToken: () => ref.session!.accessToken(),
    onUnauthorized: () => ref.session!.refresh(),
    allowHttp: false,
  });
  const session = new SessionManager({ api, storage: new MemoryStorage(), store });
  ref.session = session;
  return { server, auth, store, api, session };
}

const team = (over: Record<string, unknown> = {}) => ({
  id: TEAM,
  name: "Writers",
  role: "owner",
  member_count: 1,
  created_at: "2026-11-20T03:00:00Z",
  updated_at: "2026-11-20T03:00:00Z",
  ...over,
});

describe("invitation codes and team names", () => {
  it("finds the code in a pasted share message", () => {
    expect(extractCode(CODE)).toBe(CODE);
    expect(extractCode(`  ${CODE}\n`)).toBe(CODE);
    expect(extractCode(`Join my team “Writers” in Notes … enter: ${CODE}`)).toBe(CODE);
    expect(extractCode("ni_short")).toBeNull();
    expect(extractCode("")).toBeNull();
  });

  it("accepts 1 to 100 characters on one line", () => {
    expect(cleanTeamName("  Nhóm viết  ")).toBe("Nhóm viết");
    expect(cleanTeamName("   ")).toBeNull();
    expect(cleanTeamName("a\nb")).toBeNull();
    expect(cleanTeamName("x".repeat(100))).not.toBeNull();
    expect(cleanTeamName("x".repeat(101))).toBeNull();
  });
});

describe("TeamsClient", () => {
  it("sends the team id it chose, so a retry is the same request", async () => {
    const t = setup();
    await t.session.signIn("alice@example.test", "correct horse battery");
    const ids: string[] = [];
    t.server.on("POST", "/v1/teams", (req) => {
      const b = req.body as { id: string; name: string };
      ids.push(b.id);
      return { status: ids.length === 1 ? 201 : 200, body: team({ id: b.id, name: b.name }) };
    });
    const client = new TeamsClient(t.api, () => TEAM);
    const first = await client.create("Writers");
    const again = await client.create("Writers", first.id);
    expect(ids).toEqual([TEAM, TEAM]);
    expect(again.id).toBe(TEAM);
  });

  it("calls the documented paths with the bearer token", async () => {
    const t = setup();
    await t.session.signIn("alice@example.test", "correct horse battery");
    const user = "44444444-4444-4444-8444-444444444444";
    const inv = "55555555-5555-4555-8555-555555555555";
    t.server.on("GET", "/v1/teams", () => ({ status: 200, body: { items: [team()] } }));
    t.server.on("GET", "/v1/teams/:id", () => ({ status: 200, body: { ...team(), members: [] } }));
    t.server.on("PATCH", "/v1/teams/:id", () => ({ status: 200, body: team({ name: "New" }) }));
    t.server.on("GET", "/v1/teams/:id/invitations", () => ({ status: 200, body: { items: [] } }));
    t.server.on("POST", "/v1/teams/:id/invitations", () => ({
      status: 201,
      body: {
        invitation: {
          id: inv,
          created_by: ALICE,
          created_at: "2026-11-20T03:00:00Z",
          expires_at: "2026-11-27T03:00:00Z",
        },
        code: CODE,
      },
    }));
    t.server.on("DELETE", "/v1/teams/:id/invitations/:inv", () => ({ status: 204 }));
    t.server.on("PATCH", "/v1/teams/:id/members/:user", (req) => ({
      status: 200,
      body: {
        user_id: user,
        email: "bob@example.test",
        role: (req.body as { role: string }).role,
        joined_at: "2026-11-20T03:00:00Z",
      },
    }));
    t.server.on("DELETE", "/v1/teams/:id/members/:user", () => ({ status: 204 }));
    t.server.on("DELETE", "/v1/teams/:id", () => ({ status: 204 }));
    t.server.on("POST", "/v1/invitations/join", () => ({
      status: 200,
      body: team({ role: "member" }),
    }));

    const c = new TeamsClient(t.api);
    expect((await c.list())[0]?.name).toBe("Writers");
    expect((await c.get(TEAM)).members).toEqual([]);
    expect((await c.rename(TEAM, "New")).name).toBe("New");
    expect(await c.invitations(TEAM)).toEqual([]);
    expect((await c.invite(TEAM)).code).toBe(CODE);
    await c.revokeInvitation(TEAM, inv);
    expect((await c.setRole(TEAM, user, "owner")).role).toBe("owner");
    await c.removeMember(TEAM, user);
    await c.remove(TEAM);
    expect((await c.join(` ${CODE} `)).role).toBe("member");

    const sent = t.server.requests.filter(
      (r) => r.path.startsWith("/v1/teams") || r.path.startsWith("/v1/invitations"),
    );
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /v1/teams",
      `GET /v1/teams/${TEAM}`,
      `PATCH /v1/teams/${TEAM}`,
      `GET /v1/teams/${TEAM}/invitations`,
      `POST /v1/teams/${TEAM}/invitations`,
      `DELETE /v1/teams/${TEAM}/invitations/${inv}`,
      `PATCH /v1/teams/${TEAM}/members/${user}`,
      `DELETE /v1/teams/${TEAM}/members/${user}`,
      `DELETE /v1/teams/${TEAM}`,
      "POST /v1/invitations/join",
    ]);
    for (const r of sent) expect(r.headers["authorization"]).toMatch(/^Bearer /);
    expect(sent.at(-1)?.body).toEqual({ code: CODE });
  });

  it("previews a code without signing in", async () => {
    const t = setup();
    t.server.on("POST", "/v1/invitations/preview", (req) =>
      (req.body as { code: string }).code === CODE
        ? { status: 200, body: { team_name: "Writers", expires_at: "2026-11-27T03:00:00Z" } }
        : errorReply(404, "invitation_invalid"),
    );
    const c = new TeamsClient(t.api);
    expect((await c.preview(CODE)).team_name).toBe("Writers");
    expect(t.server.requests.at(-1)?.headers["authorization"]).toBeUndefined();
    await expect(c.preview("ni_" + "B".repeat(43))).rejects.toMatchObject({
      code: "invitation_invalid",
    });
  });

  it("fails offline with a network error", async () => {
    const t = setup();
    await t.session.signIn("alice@example.test", "correct horse battery");
    t.server.dropNext = true;
    await expect(new TeamsClient(t.api).list()).rejects.toBeInstanceOf(NetworkError);
  });
});

describe("SessionManager.acceptInvitation", () => {
  it("creates the account, signs in and switches to its space", async () => {
    const t = setup();
    t.server.on("POST", "/v1/invitations/accept", async (req) => {
      const b = req.body as { code: string; email: string; password: string };
      if (b.code !== CODE) return errorReply(404, "invitation_invalid");
      // The new account answers like a sign-in (the LoginResponse shape), with 201.
      t.auth.addUser(b.email, b.password, NEW_USER);
      const login = await t.server.fetch("https://api.example.test/v1/auth/login", {
        method: "POST",
        headers: {},
        body: JSON.stringify({ email: b.email, password: b.password }),
      });
      return { status: 201, body: JSON.parse(await login.text()) as unknown };
    });
    await t.session.acceptInvitation(` ${CODE} `, " carol@example.test ", "correct horse battery");
    expect(t.session.state).toBe("signed_in");
    expect(t.session.userId).toBe(NEW_USER);
    expect(t.session.email).toBe("carol@example.test");
    expect(t.store.space).toBe(accountSpace(NEW_USER));
    expect(t.server.requests.find((r) => r.path === "/v1/invitations/accept")?.body).toEqual({
      code: CODE,
      email: "carol@example.test",
      password: "correct horse battery",
    });
  });

  it("stays signed out on a refusal and maps it to a clear message", async () => {
    const t = setup();
    for (const code of ["account_limit_reached", "account_exists"]) {
      t.server.on("POST", "/v1/invitations/accept", () => errorReply(409, code));
      const err = await t.session
        .acceptInvitation(CODE, "carol@example.test", "correct horse battery")
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(t.session.state).toBe("signed_out");
      expect(errorKey(err)).toBe(
        code === "account_exists" ? "accountExists" : "accountLimitReached",
      );
    }
    await expect(t.session.acceptInvitation(CODE, "not-an-email", "x")).rejects.toBeInstanceOf(
      InvalidEmailError,
    );
  });
});

describe("errorKey for team errors", () => {
  it("has a message for every team error code", () => {
    const cases: [string, number, string][] = [
      ["invitation_invalid", 404, "invitationInvalid"],
      ["team_limit_reached", 409, "teamLimitReached"],
      ["invitation_limit_reached", 409, "invitationLimitReached"],
      ["already_member", 409, "alreadyMember"],
      ["last_owner", 409, "lastOwner"],
      ["not_owner", 403, "notOwner"],
    ];
    for (const [code, status, key] of cases) expect(errorKey(new ApiError(status, code))).toBe(key);
  });
});
