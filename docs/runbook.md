# Runbook: note server and app

> Production for calmnote.me (one VPS, Docker Compose, Caddy, R2) is described step by step in
> [`deploy-calmnote.md`](deploy-calmnote.md). The Fly.io commands below are the alternative.

For the person who runs the server (the operator, usually the team owner). Commands assume the
production server on Fly.io as drafted in `apps/api/deploy/fly/fly.toml`; on another host, use its
equivalents (the server only needs Postgres, one container, one volume and HTTPS in front).

## Before the first deploy (decisions and accounts)
- [ ] Host chosen (draft: Fly.io, region `sin`), app name, domain.
- [ ] Managed Postgres with encryption at rest and daily backups kept off the database host; record
      the provider's statement on encryption at rest as evidence (R7.AC2, BR11).
- [ ] Off-site storage for backups and the audit file (another provider or account than the server).
- [ ] Expo EAS account; Apple Developer and Google Play accounts for internal distribution.
- [ ] AI provider (optional, P8): see `apps/api/README.md` "AI answers". Off until set.
- [x] App identity: calmnote, `me.calmnote.app`, scheme `calmnote://` (cannot change after the first store upload).

## First deploy
1. `fly launch --no-deploy --copy-config --config apps/api/deploy/fly/fly.toml` (fill every REPLACE_ME).
2. `fly volumes create note_data --region sin --size 3`.
3. Secrets (never in files): `fly secrets set DATABASE_URL=... JWT_SIGNING_KEY=$(openssl rand -base64 32)`.
   The JWT key must stay the same across deploys; changing it signs everyone out.
4. `fly deploy --config apps/api/deploy/fly/fly.toml`. The release command runs `admin migrate`.
5. Check: `curl https://<app>/health` → `{"status":"ready"}`; `fly logs` shows `listening`.
   Verify the volume: upload an image from the app and check `fly ssh console` is not needed (the image
   is distroless): `fly logs` must not show "AUDIT_LOG_PATH: the audit file cannot be opened". If it
   does, the volume is owned by root: mount it at a path created in the image (`/var/lib/note`) and
   point `ATTACHMENTS_DIR` / `AUDIT_LOG_PATH` there.
6. First account: `fly ssh console -C "/api admin bootstrap --email you@example.com"` (the password is
   read from the terminal). Everyone else joins with team invitations.
7. Account limit (default 10): `/api admin account-limit [--set N]`.
8. Point the app at the server: `apps/mobile/app.json` `extra.serverUrl` (https only in release builds).

## Every release
1. Backup first: `BACKUP_DATABASE_URL=<prod url> pnpm db:backup` (through `fly proxy` if the database
   is private), and copy the dump and its `.json` off-site.
2. Copy the audit file off-site (`fly ssh sftp get /data/audit/audit.log`).
3. `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm api:test-int`, `pnpm sync:e2e` green.
4. `fly deploy`. Migrations are expand/contract: the previous release still works on the new schema.
5. Smoke: sign in on a phone, create a note, see it on a second device within 5 s.
6. App: `eas build --profile preview` for the team (internal distribution); production builds only
   with the owner's approval. If a sync protocol change needs every app updated, raise
   `MIN_APP_VERSION` (local notes stay usable on old apps).

## Daily
- Backup + audit file copy (automate both on the operator's machine or a scheduled job).
- Weekly or after any backup change: `pnpm db:restore-drill` with `DRILL_ADMIN_URL` pointing at a
  throwaway Postgres and `AUDIT_FILE` at the copied audit log; keep the report.

## Restore (data loss or corruption)
1. Stop writes: `fly scale count 0`.
2. Restore the newest good dump into a fresh database (`pg_restore --no-owner --no-acl`).
3. `DATABASE_URL=<restored> api admin migrate`, then
   `api admin replay-audit --since <backup time minus 5 min> < audit.log` (re-applies revokes,
   removals, purges, invitation use; ends every session; clears passwords changed after the backup).
4. Do what the replay report says: `reset-password` for the listed accounts, re-invite lost accounts.
5. Point `DATABASE_URL` at the restored database, `fly scale count 1`, smoke test.
6. Attachment files are on the volume: if the volume was lost too, images uploaded after the last volume
   snapshot show as missing; tell the team.

## Incidents
| Symptom | Action |
|---------|--------|
| A device was lost or a password leaked | `api admin reset-password --email ...` (ends every session) |
| Someone must leave | Team owner removes them in the app; operator: `api admin remove-user --email ...` (frees an account slot) |
| Bad release | `fly deploy --image <previous image>`; the previous release still works on the newer schema |
| Broken app build | Withdraw it; set `MIN_APP_VERSION` to the last good build |
| Server shows `limit exceeded` / 4006 for many devices | Expected only above ~100 sockets; check for a reconnect loop in `fly logs` |
| AI costs too high | Lower `AI_DAILY_REQUESTS` / `AI_DAILY_TOKENS`, or `AI_PROVIDER=disabled` |

## AI agents (MCP)

See `docs/agents.md`: set `MCP_ENABLED=true` and `PUBLIC_BASE_URL=https://your-domain`, put the server
behind HTTPS with `TRUSTED_PROXIES` set, and (for "Continue with Google" on the consent page) add
`{PUBLIC_BASE_URL}/oauth/authorize/google/callback` to `OAUTH_ALLOWED_REDIRECTS`.

## Google sign-in for the app (P11)

The app uses the server's Google flow. To offer it, set the server's Google client settings and add
the app's redirect to `OAUTH_ALLOWED_REDIRECTS` (comma-separated): `calmnote://auth/google` (change
it with the app's scheme when the final app name is chosen in P9). Without them the app's
"Sign in with Google" button answers that the server does not offer it.

Google signs in an account that is linked, or whose email Google has verified. When
`SIGN_UP_OPEN=true`, a verified Google email with no account gets a new one, with no password and
the Google identity linked (audit event `account_created`, actor `google`); the person can set a
password later through "Forgot password". With sign-up closed, such a sign-in is refused.

## The web version (P13)

The web app is static files in `apps/web/dist` (`node scripts/build-web.mjs`, with `WEB_API_URL`
set to the API's address). Serve them over HTTPS from any static host.

- The API must allow the site's origin: put it in `CORS_ALLOWED_ORIGINS` (for example
  `https://notes.example.com`). Without it the browser blocks every call.
- For Google sign-in on the web, add the site's address with a trailing slash (for example
  `https://notes.example.com/`) to `OAUTH_ALLOWED_REDIRECTS` and to the Google client's redirect
  addresses, as for the app. Without it the sign-in page says the server does not offer Google.
- The browser keeps the notes in its own database (IndexedDB) and the refresh token in
  localStorage; signing out removes the account's notes from that browser.
- Reminders show as browser notifications only while the page is open; a push server would be
  needed for closed pages.

## Web Push reminders (closed web pages)

Without it, a web page reminds only while it is open. To remind also when it is closed:

1. Make a key pair once: `docker compose run --rm -T api admin vapid` prints `VAPID_PUBLIC_KEY`,
   `VAPID_PRIVATE_KEY` and a `VAPID_SUBJECT` example. Keep the private key secret and the pair the
   same for good (browsers subscribe to the public key; a new pair means everyone subscribes again).
2. Set the three variables (`VAPID_SUBJECT` is `mailto:you@yourdomain` or an `https:` address) and
   restart. Without the keys the routes (`/v1/push*`) are not mounted and the web app says so.
3. In the web app: Settings, "Reminders when the page is closed", Allow.

The server checks every 30 seconds, reads each task's day and time in the time zone the browser
told it, and sends a push when a reminder is due (at most once, and only for five minutes after its
time). A browser the push service says is gone is forgotten. Nothing about the notes is sent: only
the task's title and its time.

## Forgotten passwords and open sign-up (email)

Both send a link by email and are off until the server has a mail service. Any SMTP service works
(Resend, Amazon SES, Mailgun, your own):

1. At the mail service: verify the domain the emails come from (SPF and DKIM records), create SMTP
   credentials.
2. In `.env`: `SMTP_HOST`, `SMTP_PORT` (587, or 465), `SMTP_USERNAME`, `SMTP_PASSWORD` and `MAIL_FROM`
   (`calmnote <no-reply@example.com>`). Restart the api. "Forgot password?" now shows on the sign-in page.
3. Only when anyone may create an account: `SIGN_UP_OPEN=true`. The account limit still holds
   (`api admin account-limit`); a full server says so instead of sending an email.

The links open the web version (`WEB_HOST`). A reset link works for one hour and signs every device out;
a sign-up link works for 24 hours. The answer never says whether an address has an account; the emails do,
to the owner of the address. A failed email is in the log as "an email was not sent", without the address.

## Push notifications on the phone

Off until all of this is done once (nothing of it can be done from the repository alone):

1. An Expo account and project: `npx eas-cli init` in `apps/mobile` writes `extra.eas.projectId` in
   `app.json`. Without it the app never registers and hides the setting.
2. Android: a Firebase project with the app `me.calmnote.app`; put `google-services.json` in `apps/mobile`,
   name it in `app.json` (`android.googleServicesFile`), and upload the service account key for FCM V1
   with `npx eas-cli credentials`.
3. iOS: an Apple Developer account; `npx eas-cli credentials` makes the push key. The iOS builds
   themselves: [ios-build.md](ios-build.md).
4. On the server: `PHONE_PUSH=true` in `.env`; then a new build of the app.

What is sent: a silent wake when a task or reminder changed on another device (the phone then syncs and
sets its own reminders again), and a short text for a new notice ("Someone mentioned you"). Texts of notes
and tasks are never in a push. The server talks to `exp.host`; Expo passes it on to Google or Apple.
