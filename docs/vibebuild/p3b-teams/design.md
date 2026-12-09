# P3b design: teams, invitations, limits and operations

Status: decided autonomously (the user asked on 2026-11-20 to continue the remaining phases without
waiting for their review). Inputs: ROADMAP P3b row; project-plan 01-requirements v7 (BR1, BR14,
BR15, BR17, R5.AC1, R5.AC6, R5.AC7, R5.AC9, US6, US7, US19-US22, R7.AC2), 03-plan v5 (P3b), 04-design
v5 ("Accounts and limits", "Team ownership", "Data restore"); the P3a-api server and the P3a-app app.

## Intent
A team can be formed safely: anyone signed in can make a team, invite people with a single-use code
that expires in 7 days, and run the team (rename, promote, demote, remove, leave, delete) without
ever leaving it ownerless. The operator caps the number of accounts, can remove a user, and can take
a backup and prove that a restore works.

Out of scope (P4): sharing notes through a team, revoking shares on removal and the "affected
shares" preview. Removal and team deletion are built so that P4 only adds the share revocation inside
the same transactions.

## Decisions
| # | Decision | Why | Rejected |
|---|----------|-----|----------|
| D1 | Team ids are chosen by the client; creating a team with an id you already created with the same name answers the existing team (200), anything else with that id is `409 conflict` | A retry after a lost answer must not use up a second team slot; same pattern as notes and folders without an idempotency table | Server ids plus Idempotency-Key (more machinery for an online-only call) |
| D2 | An invitation is a bearer code `ni_` + 32 random bytes (base64url), shown once; only its SHA-256 is stored; not bound to an email | No mail delivery exists; a code shared through any chat app is the simplest flow; 256 bits cannot be guessed; per-address rate limits on the public calls | Email-bound invites (no way to verify the email) |
| D3 | Every invalid invitation (unknown, used, revoked, expired, team gone) gets one answer `404 invitation_invalid` | A holder learns nothing about other codes | Distinct codes per state |
| D4 | Two ways to accept: `POST /v1/invitations/accept` (public: creates the account and signs in) and `POST /v1/invitations/join` (signed in: adds a membership) | BR15: an existing user can always join another team; only new accounts count against the limit | One endpoint that guesses |
| D5 | An accept with the email of an existing account answers `409 account_exists` and leaves the invitation valid | The person should sign in and use "join"; only someone who holds a valid code learns that the email has an account | Silently attaching the invitation to that account (anyone with a code could add a membership to someone else's account) |
| D6 | The account limit lives in the database (`server_settings`, default 10) and is set with `api admin account-limit --set N` | The operator can raise it without a restart (US21: "operator raises the limit: the invitation can be accepted") | An env var (needs a restart) |
| D7 | An account counts while `users.disabled_at IS NULL`; operator removal disables the account (sessions end, memberships end) and so frees a slot | Notes keep a valid owner row; the existing sign-in already refuses disabled accounts | Deleting the user row (notes, change log and audit references would break) |
| D8 | The accept transaction locks the `server_settings` row, counts accounts, inserts the user and the membership and marks the invitation used; a refusal rolls back everything | BR15 "checking the limit and using up the invitation happen in one step"; concurrent accepts serialize on one row | Advisory lock (the settings row is already the natural lock) |
| D9 | Team creation takes a per-user advisory transaction lock, counts teams the user created that still exist (max 3) | R5.AC7: concurrent creates cannot pass the limit; "a team counts toward its creator's limit only while it exists" | Counting owned teams (ownership moves; the rule says "created") |
| D10 | Every membership change locks the team row first (`SELECT ... FOR UPDATE`), then checks roles | The last-owner rule (BR17) cannot be broken by two owners demoting each other at the same moment | Checking without a lock |
| D11 | Role decisions live in the permission module (`permission.DecideTeam`), next to note and folder decisions; a non-member gets `forbidden_or_missing` like a stranger to a note | One place decides access (PROJECT protected area) | Checks inside each handler |
| D12 | Owners may remove members and other owners (not the last owner); anyone may leave (not the last owner); owners promote and demote | BR17 | Single fixed owner |
| D13 | Operator removal of a user who is the last owner of a team: if the team has other members, the longest-standing member (earliest join, then lowest id) becomes owner; otherwise the team is deleted. Both are written to the audit log | The operator must be able to remove anyone (US19, "frees an account slot") and a team must never be stuck | Refusing removal (the operator would need SQL) |
| D14 | Pending invitations per team are capped at 20; creating invitations is limited to 30 per user per hour; the public preview/accept calls share the per-address limiter (20 per minute) | Invitation abuse (03-plan risk) | No caps |
| D15 | Membership is fetched with `GET /v1/teams` and `GET /v1/teams/{id}`, not through the change feed | P3b has no team data on the device that needs offline sync; P4 adds share rows to the change feed where they matter | Change-feed rows for memberships now |
| D16 | The audit log can also go to a file (`AUDIT_LOG_PATH`, its own volume), outside the database, in addition to stdout | The restore drill needs the events after the backup from somewhere that is not the backup | Only stdout (docker logs rotate away) |
| D17 | Restore drill: `pnpm db:backup` writes a `pg_dump -Fc` file; `pnpm db:restore-drill` restores the newest dump into a throwaway Postgres, runs `api admin replay-audit --since <backup time>` over the audit file, revokes every session, checks the result, and removes the throwaway database | US19, R7.AC2; RI14 (re-apply invite use, memberships, revokes, purges) | Manual runbook only |
| D18 | Production hosting is not chosen or deployed in this run (it spends money and publishes a service); the runbook lists what the host must provide and the drill works against any Postgres | The user's approval is needed for anything outward-facing | Deploying to Fly.io now |

## Data (migration 0013_teams.sql)
- `server_settings(id=1, account_limit int >= 1, default 10)`.
- `teams(id uuid, name 1-100 chars, created_by -> users, created_at, updated_at)`; index on `created_by`.
- `team_members(team_id -> teams ON DELETE CASCADE, user_id -> users, role owner|member, joined_at)`,
  primary key `(team_id, user_id)`, index on `user_id`.
- `invitations(id, team_id -> teams ON DELETE CASCADE, token_hash bytea unique, created_by, created_at,
  expires_at, used_at, used_by, revoked_at)` with checks: used and revoked are exclusive; `used_at` and
  `used_by` set together; `expires_at > created_at`.

## API (all under `/v1`, contract first in `openapi.yaml`)
| Call | Who | Answer |
|------|-----|--------|
| `GET /teams` | signed in | my teams with my role and the member count |
| `POST /teams {id, name}` | signed in | 201 team (I am owner); 200 replay; 409 `team_limit_reached`; 409 `conflict` |
| `GET /teams/{id}` | member | team plus members (id, email, role, joined_at) |
| `PATCH /teams/{id} {name}` | owner | team |
| `DELETE /teams/{id}` | owner | 204; memberships and invitations end |
| `GET /teams/{id}/invitations` | owner | pending invitations (never the code) |
| `POST /teams/{id}/invitations` | owner | 201 invitation plus the code (only time it is shown); 409 `invitation_limit_reached`; 429 |
| `DELETE /teams/{id}/invitations/{invitation_id}` | owner | 204 |
| `PATCH /teams/{id}/members/{user_id} {role}` | owner | member; 409 `last_owner` |
| `DELETE /teams/{id}/members/{user_id}` | owner, or the member themself (leave) | 204; 409 `last_owner` |
| `POST /invitations/preview {code}` | public, rate-limited | team name and expiry; 404 `invitation_invalid` |
| `POST /invitations/accept {code, email, password}` | public, rate-limited | 201 LoginResponse; 404 `invitation_invalid`; 409 `account_limit_reached` / `account_exists` |
| `POST /invitations/join {code}` | signed in | 200 team; 404 `invitation_invalid`; 409 `already_member` |

New error codes: `team_limit_reached`, `account_limit_reached`, `account_exists`,
`invitation_invalid`, `invitation_limit_reached`, `already_member`, `last_owner`.

## Operator commands (`api admin ...`)
- `account-limit` (prints accounts in use and the limit) / `account-limit --set N`.
- `remove-user --email X` (D7, D13).
- `replay-audit --since <RFC 3339>` reading audit lines on stdin (D17). Replayed: `team_deleted`,
  `member_removed`, `member_left`, `role_changed`, `invitation_revoked`, `invitation_used`,
  `account_removed`, `account_limit_set`, `note_deleted_now`, `notes_purged`, `folder_deleted_now`,
  `folders_purged`; every session is revoked at the end. Events that created data after the backup
  (`team_created`, `account_created`, `member_joined`) cannot be re-created and are listed as lost;
  `password_changed` / `password_reset` users are listed as "reset the password" (the new hash is not
  in the audit log by design).

## App
- Settings gets a "Teams" entry; screens: team list (create, join with a code), team detail (members
  with promote / demote / remove for owners, invitations with create / share / revoke, rename, leave,
  delete). Online-only; offline shows "needs a network".
- Sign-in screen gets "I have an invitation": code, email, password (with the password rule), then
  the same signed-in path as a password sign-in (guest-upload question included).
- Vietnamese and English texts for every new string; error codes mapped to messages.

## Tests
- Permission: `DecideTeam` table (role x action, non-member).
- Integration (real Postgres): create/limit/replay; invite create/preview/accept/join; single use;
  expiry; revoke; account limit incl. concurrent accepts with one slot left and "existing user can
  still join" and "lowering the limit keeps existing accounts"; failed accept leaves the invitation
  valid; last-owner rules incl. concurrent demotes; team deletion; operator removal incl. ownership
  hand-over; replay-audit idempotency.
- Contract: every new response checked against `openapi.yaml` by `apitest`; generated TS types.
- App: API calls and error mapping (unit), i18n completeness.
