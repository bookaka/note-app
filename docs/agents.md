# Letting AI agents work on your notes (MCP)

An agent such as Claude, Cursor or ChatGPT connects to the server over the Model Context Protocol
(MCP), signs in as a person with OAuth, and can then search, read, create and edit that person's notes
(as Markdown) and tasks. Everything it writes syncs to the person's devices and is kept in the note's
history. The person can end an agent's access at any time in the app (Settings > Connected apps).

## Turning it on (operator)

Off by default. Set these on the API server:

- `MCP_ENABLED=true`
- `PUBLIC_BASE_URL=https://notes.example.com` — the address agents reach the server at. It must be
  https for agents that run on the web (Claude, ChatGPT). It is the issuer of the agents' tokens, so
  changing it signs every agent out.
- `JWT_SIGNING_KEY` — already required; the agents' access tokens use a key derived from it.

The server then also answers:

| Path | What |
|---|---|
| `POST /mcp` | the MCP endpoint (Streamable HTTP, JSON-RPC 2.0) |
| `/.well-known/oauth-protected-resource` | RFC 9728: tells an agent where to sign in |
| `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration` | RFC 8414 / OpenID Connect discovery |
| `POST /oauth/register` | RFC 7591 dynamic client registration (the agent registers itself) |
| `GET /oauth/authorize` | the sign-in and consent page |
| `POST /oauth/token`, `POST /oauth/revoke` | tokens, refresh, revocation |
| `GET /oauth/userinfo`, `GET /oauth/jwks.json` | OpenID Connect |
| `GET /v1/me/connections`, `DELETE /v1/me/connections/{id}` | the app's "Connected apps" screen |

Put the server behind HTTPS (see `docs/runbook.md`). Run migration 0021 (it runs with
`MIGRATE_ON_START`).

## Connecting an agent (person)

Give the agent the server's MCP address, `https://notes.example.com/mcp`. It opens a page to sign in
(email and password) and to choose what to allow: read notes, edit notes, read tasks, edit tasks. For
Claude: Settings > Connectors > Add custom connector. For Claude Code:
`claude mcp add --transport http notes https://notes.example.com/mcp`.

## What the agent can do

When it connects, the server gives the agent instructions on how notes are organized (folders,
sub-pages, tags, `[[links]]`, pins, styles) and how to edit safely. The tools:

| Area | Tools |
|---|---|
| Find | `search_notes` (mode `words`, or `meaning` through the recall index when it is on), `list_notes` (filter by `tag`, `folder_id`, `""` for no folder, or `parent_id`), `read_note` (also its folder, parent, sub-pages, pin and style) |
| Write | `create_note` (`folder_id`, `parent_id`), `append_to_note`, `replace_section`, `update_note` (title, tags, `pinned`), `trash_note` (to the trash, never deleted for good) |
| Organize | `list_folders`, `create_folder`, `update_folder` (rename, move), `move_note` (folder and/or parent page), `set_style` (emoji icon and color, for a note or a folder) |
| Tasks | `list_tasks` (with each task's steps), `create_task` (`parent_id` makes a step), `update_task`, `complete_task`, `delete_task` (final: tasks have no trash) |

Notes are Markdown: headings, lists, checklists, quotes, code, tables, callouts (`> [!NOTE]`), toggles
(`<details><summary>`) and links to other notes written `[[Exact title]]` (the same text the app writes;
read back unescaped). A sub-page goes in its parent's folder unless a folder is named, and sub-page
links, pins and styles are the person's own items, synced to their devices like ones made in the app.

Not offered to agents, on purpose: attachments (files and pictures), sharing and teams, place
reminders, comments and the in-app AI chat.

## Google sign-in on the consent page

The consent page offers "Continue with Google" when Google sign-in is configured for the API
(`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, with `{PUBLIC_BASE_URL}/v1/auth/google/callback` registered
in the Google console, as for the app) **and** this address is listed in `OAUTH_ALLOWED_REDIRECTS`:

    {PUBLIC_BASE_URL}/oauth/authorize/google/callback

Without the second part the button is not shown and the server logs the address to add. It signs in
an existing account only (the same rule as the app's Google sign-in). The request stays tied to the
browser by a short-lived cookie, and the PKCE verifier is computed from a key only the server has.

Another provider (for example Apple) is one more implementation of `oauth.Provider` passed in
`oauth.Config.Providers`; the page, routes and tests already handle any number of them.

## How it stays safe

- OAuth 2.1 with PKCE (S256 only), exact redirect URIs (loopback may use any port), single-use codes
  that expire in a minute, access tokens of 30 minutes bound to the MCP endpoint, rotating refresh
  tokens with reuse detection (a retired token sent later ends the grant).
- Access tokens use a key and issuer of their own: the app's own tokens do not work on `/mcp` and the
  agents' tokens do not work on `/v1`.
- Each grant has scopes the person picks; a tool outside them is refused and not offered.
- Revoking a grant stops it at once (this server forgets it immediately; other servers within 5 s).
- Every call runs as the person through the same permission checks as the app (`permission.Scope`);
  a note that is not theirs looks the same as one that does not exist. Sign-in attempts on the consent
  page are throttled like the app's own; registrations and MCP calls are rate limited.
- Audit lines (ids only, never text): `agent_grant_created`, `agent_grant_revoked`,
  `agent_grant_reuse`, `agent_tool`.
- Markdown is converted on the server to the editor's own structure (`internal/mdnote`) and checked
  against the editor's schema in `apps/mobile/editor-web/mdnote-go.test.ts`.

## How it was checked

- Unit tests for every part, an in-process journey of an agent (`internal/mcp/e2e_test.go`), and integration
  tests against PostgreSQL for the OAuth store and for the agent service over the real notes, body,
  lifecycle and user-item services (`pnpm api:test-int`).
- A real server (the built binary, migrations applied, `MCP_ENABLED=true`) driven over HTTP: sign-in
  metadata, registration, consent, token, all 12 tools, the app's own API seeing the note and task, the
  connections list, and agent and app tokens refused on each other's routes. Vietnamese text and emoji
  survive in titles, bodies and search.
- Not checked with a real agent (Claude, Cursor): that needs the server on HTTPS with a domain.

## Known limits

- Rate limits (registrations, sign-in tries) key on the connecting address. Behind a reverse proxy set
  `TRUSTED_PROXIES` (already used by the API) so the address in `X-Forwarded-For` is used; without it
  every person looks like the proxy and shares one limit.
- The consent page shows the app's name and where it sends the person back to. Any program can register
  under any name (that is how dynamic registration works), so the person is asked to check the address.
- The ID token's signing key lives for the life of the process (JWKS is republished on restart).
- Search looks at titles and tags of up to 400 notes and the text of the 120 newest ones.
- A task linked to a checklist item follows that item in the app, so completing it from an agent may
  not show until the item is ticked.
- `third_party/ygo` is a patched copy of the Yjs library (typed attributes); see
  `apps/api/third_party/ygo/NOTE-LOCAL-CHANGES.md`.
