# Deploying calmnote.me on one VPS

One machine (2 cores, 4 GB RAM, 35 GB disk) runs everything: Caddy (HTTPS and the web version), the
API and PostgreSQL, with Docker Compose. Pictures and files live in Cloudflare R2, and the backups go
to a second R2 bucket. Nothing is built on the server: GitHub Actions builds the images and the server
only pulls them.

```
phone app, browser ──https──▶ Caddy :443 ──▶ api:8080 ──▶ db (no way out of the machine)
                                 │                │
                                 └ web files      └──▶ R2 (media)         backup.sh ──▶ R2 (backups)
```

What is in `deploy/production/`: `docker-compose.yml`, `Caddyfile`, `web.Dockerfile`,
`.env.example`, `backup.sh` and the systemd timer in `systemd/`. The images are built by
`.github/workflows/release.yml`.

Sizing, from the analysis before this was written: the hardware is enough for what the design
supports (about ten people writing at once, one API instance). Estimated memory: system and Docker
0.5–0.7 GB, PostgreSQL 0.5–1 GB, API 0.1–0.3 GB, Caddy under 0.1 GB. These are estimates, not
measurements on this machine: see "After the first deploy".

## 0. What you need first

- The domain `calmnote.me` and access to its DNS.
- A Cloudflare account with R2 on: two buckets (say `calmnote-media` and `calmnote-backups`) and two
  API tokens, each limited to its own bucket with Object Read & Write. Note the account id.
- The repository on GitHub (the release workflow pushes the images to `ghcr.io`).
- An SSH key pair for the server.

## 1. DNS

Make three records pointing at the server's IPv4 address: `calmnote.me`, `www.calmnote.me` and
`api.calmnote.me` (type A). If the DNS is on Cloudflare, set them to "DNS only" (grey cloud): Caddy
gets its own certificates and sees the real client addresses. Wait until `nslookup api.calmnote.me`
answers with the address before starting Caddy (Let's Encrypt limits failed attempts).

## 2. Prepare the server (once)

As root on a fresh Ubuntu or Debian:

```bash
# an ordinary user for every day, with the SSH key; then turn off password and root login
adduser deploy && usermod -aG sudo deploy
mkdir -p /home/deploy/.ssh && cp ~/.ssh/authorized_keys /home/deploy/.ssh/ && chown -R deploy: /home/deploy/.ssh
sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/; s/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
systemctl restart ssh        # keep this session open and test a second login as deploy first

# firewall: only SSH, HTTP and HTTPS (Docker publishes only Caddy's ports 80 and 443)
apt-get update && apt-get install -y ufw unattended-upgrades curl
ufw default deny incoming && ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443 && ufw --force enable

# 2 GB of swap, so a memory spike slows the machine down instead of killing a process
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

# Docker (the official packages) and compose
curl -fsSL https://get.docker.com | sh
usermod -aG docker deploy
```

## 3. Put the files on the server

```bash
sudo mkdir -p /opt/calmnote && sudo chown deploy: /opt/calmnote
scp -r deploy/production/{docker-compose.yml,backup.sh,check.sh,.env.example,systemd} deploy@SERVER:/opt/calmnote/
ssh deploy@SERVER
cd /opt/calmnote && chmod +x backup.sh check.sh && cp .env.example .env && chmod 600 .env
```

Edit `.env`:

- `ACME_EMAIL`, `R2_ACCOUNT_ID`, `R2_BUCKET`, the R2 keys, and the `BACKUP_R2_*` values.
- `POSTGRES_PASSWORD=$(openssl rand -hex 24)` and `JWT_SIGNING_KEY=$(openssl rand -base64 32)`.
  Keep a copy of both in a password manager: **the JWT key must never change** (a new one signs
  everybody out), and the database password is needed to restore.
- `API_IMAGE` and `WEB_IMAGE` after step 4.

## 4. Build the images

On your computer: `git tag v0.1.0 && git push origin v0.1.0`. The workflow runs the checks, builds the
web version with `https://api.calmnote.me` inside, and pushes `calmnote-api` and `calmnote-web` to
`ghcr.io/<your-github-name>/`. (If you change the API's address, set the repository variable
`WEB_API_URL`.)

The images are private by default. Either make the two packages public in GitHub (they hold no
secrets) or log the server in once:
`echo <token with read:packages> | docker login ghcr.io -u <github-name> --password-stdin`.

Put the tag in `.env` (`API_IMAGE=ghcr.io/<name>/calmnote-api:v0.1.0`, the same for `WEB_IMAGE`).

## 5. Start

```bash
docker compose pull
docker compose up -d
docker compose ps                      # all three "running", db "healthy"
docker compose logs -f api             # "listening"; migrations ran at start
curl https://api.calmnote.me/health    # {"status":"ready"}
```

Caddy asks for the certificates the first time a name is used; this takes a few seconds. Then:

```bash
# try the R2 keys on their own (stores a small file, reads it back, deletes it)
docker compose exec api /api admin storage-check
# the first account (the password is asked on the terminal)
docker compose exec api /api admin bootstrap --email you@example.com
# optional: how many accounts the server accepts (default 10)
docker compose exec api /api admin account-limit
```

If `storage-check` fails, its message names the setting that is wrong. Fix `.env`, then
`docker compose up -d api`.

### Asking your notes (the embedding service)

The `embed` service turns the text of your notes into vectors, so a question such as "what did I
note about the rent" finds the note even when it uses other words. Your notes are only ever sent to
this service, on this machine, never to a third party.

- It runs the model `intfloat/multilingual-e5-small` (Vietnamese and English, 384 dimensions) and
  needs about 0.85 GB of memory (`mem_limit: 1g`). On a 4 GB server that leaves little room beside
  the database (1.5 GB), the API (0.75 GB) and Caddy (0.25 GB): watch `docker stats` the first week.
- The first start downloads the model (about 470 MB) into the `embeddata` volume. It can take many
  minutes on a slow line; the health check waits up to 20 minutes. `docker compose logs -f embed`
  says `Ready` when it is done. After that it needs no network.
- The API indexes notes in the background about 20 seconds after their last change, so the first
  start with many notes takes a while: new notes are findable at once, old ones as the backlog clears.
- Postgres is the `pgvector/pgvector:pg17` image. Restore a backup into the same image, not a plain
  `postgres` one: the dump creates the `vector` extension.
- To turn it off, remove the `embed` service and `EMBED_URL` from the API: the route disappears and
  nothing is indexed. The search on the phone and web keeps working with the words on the device.
- Changing `EMBED_MODEL` to another model makes the API index every note again (vectors of different
  models are never compared). A model with another vector size needs a new migration.

### The notes chat (Gemini, optional)

The chat answers questions such as "what is the main point of my rent note" or "which items are
still open in my shopping list". Unlike the search above, it needs an AI service to write the
answer, so it is **off until you turn it on** and it is the only place note text leaves the machine.

```bash
# in /opt/calmnote/.env, then: docker compose up -d api
AI_PROVIDER=gemini
GEMINI_API_KEY=...            # from Google AI Studio; never commit it
GEMINI_MODEL=                 # empty = gemini-2.5-flash
AI_DAILY_REQUESTS=20          # per person per UTC day
AI_DAILY_TOKENS=200000
```

- It needs the embedding service above (the chat finds the passages with the same search). Without
  `EMBED_URL` the chat route does not exist.
- What is sent: only the passages of the person's notes that bear on the question (or the one note
  they asked about), and the conversation. Each person agrees to a notice naming Google Gemini before
  their first question. Notes they cannot read are never sent.
- The answer is checked on the server before the app sees it: every point must cite a passage that
  was sent and quote words that are in it; a point that does not is dropped, and with none left the
  chat says it could not find the answer. What the AI adds from its own knowledge is shown apart,
  marked as not from the notes, and only if the person turns "Let the AI add suggestions" on.
- The key is read from the environment only; it is never logged or returned. A wrong key or an
  outage shows as "the AI service did not answer" and nothing else breaks.
- Cost: Gemini bills per token on your key. The daily caps above bound it per person; lower
  `AI_DAILY_REQUESTS` or set `AI_PROVIDER=` (empty) to turn the chat off at once.
- Try it once with a real key after the first deploy and read two or three answers against their
  notes: the checks catch invented points, but whether the wording is good is for you to judge.
- After changing the model (`GEMINI_MODEL`), run the quality check on your own machine: it asks
  eight fixed questions of the real API (two the notes cannot answer) and prints how many points the
  model wrote and how many the checks kept. It costs a few requests and the key stays in your shell:
  `CALMNOTE_CHAT_EVAL=1 GEMINI_API_KEY=... go test ./internal/ai -run TestChatQualityWithGemini -v`
  (from `apps/api`). It fails if an answer the notes hold is lost or one they do not hold is shown;
  a high "dropped" share means the model's quotes are not word for word and the chat will often say
  "not found".

## 6. Backups

```bash
cd /opt/calmnote && ./backup.sh       # try it once by hand: it must end with "done"
sudo cp systemd/* /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now calmnote-backup.timer
systemctl list-timers calmnote-backup.timer
```

The script dumps the database (and lists the dump to be sure it can be restored), copies the audit
file, uploads both with checksums to `BACKUP_R2_BUCKET/<time>/`, checks they arrived, and deletes
folders older than `BACKUP_KEEP_DAYS`. Set `BACKUP_PING_URL` to a check-in address (for example a
healthchecks.io check with a 26-hour period) so a day without a backup is noticed.

### Watching the server

`check.sh` runs every ten minutes (a second systemd timer) and complains about: a container above
85% of its memory limit (the embedding service is the one to watch on 4 GB), a disk above 85%, a
container that is not healthy, and more than 1000 chat requests in a UTC day. It is silent when
all is well. A problem is printed to the journal, fails the run (`systemctl --failed`) and, when
`ALERT_WEBHOOK_URL` is set in `.env` (a Slack or Discord webhook), is sent there. Change the limits
with `ALERT_MEM_PERCENT`, `ALERT_DISK_PERCENT` and `ALERT_AI_REQUESTS_PER_DAY`.

```bash
sudo systemctl enable --now calmnote-check.timer
./check.sh; echo $?     # by hand: 0 and no output when all is well
```

Practise a restore before you need one: once after the first backup, then after any change.

### Restoring

```bash
cd /opt/calmnote
docker compose stop api caddy
# 1. fetch the folder you want from the backup bucket (rclone, the R2 dashboard, or any S3 tool)
# 2. a fresh database, then the dump
docker compose exec -T db psql -U note -d postgres -c 'DROP DATABASE note' -c 'CREATE DATABASE note'
docker compose exec -T db pg_restore --no-owner --no-acl -U note -d note < db.dump
# 3. bring the schema up to date and replay what happened after the backup (see docs/runbook.md "Restore")
docker compose run --rm api admin migrate
docker compose run --rm -T api admin replay-audit --since <backup time minus 5 minutes> < audit.log
docker compose up -d
```

Do what the replay report says (reset the listed passwords, re-invite lost accounts). Pictures and
files are in their own R2 bucket and are not touched by a database restore.

## 7. Updating

```bash
# after tagging a release (step 4), on the server:
sed -i 's#\(calmnote-\(api\|web\):\).*#\1v0.2.0#' .env   # or edit API_IMAGE and WEB_IMAGE by hand
./backup.sh                                             # a backup first, always
docker compose pull && docker compose up -d
curl https://api.calmnote.me/health
```

Rolling back is the same with the previous tag. Migrations add before they remove, so the
previous release still works on the new schema. Once a month: `docker image prune -af --filter
until=720h` so old images do not fill the 35 GB.

## 8. The phone app

`apps/mobile/app.json` has `extra.serverUrl` set to `https://api.calmnote.me`, which release builds
use. The application id is `me.calmnote.app` (also the iOS bundle id), the link scheme is `calmnote://`. They cannot
change after the first store upload, so check them once more before it.

### Signing the Android release

`expo prebuild` signs a release with the debug key, which the stores refuse and which anyone can
copy. `plugins/with-release-signing.js` makes Gradle read your own key from the environment, so
nothing secret is in the repository:

```bash
# once: make the key and keep it (and its passwords) somewhere safe and backed up. Losing it means
# no more updates of the app on Play.
keytool -genkeypair -v -storetype PKCS12 -keystore calmnote-release.jks -alias calmnote   -keyalg RSA -keysize 2048 -validity 10000

# each release build (all four phone architectures are built unless you narrow them):
export CALMNOTE_KEYSTORE_PATH=/safe/place/calmnote-release.jks
export CALMNOTE_KEYSTORE_PASSWORD=...
export CALMNOTE_KEY_ALIAS=calmnote
cd apps/mobile && npx expo prebuild --platform android --clean   # picks the plugin up
cd android && ./gradlew assembleRelease     # or bundleRelease for the Play Store (.aab)
```

With `CALMNOTE_KEYSTORE_PATH` unset the build still works and is signed with the debug key (fine for
trying it on a phone). If it is set without the password or alias the build stops. EAS Build
(`eas build -p android --profile production`) is the other way: it keeps the key for you. There the
version code comes from EAS (`eas build:version:set`), not from `app.json`.

## After the first deploy

The sizing above is an estimate. For the first week, once a day:

- `docker stats --no-stream`: the API under 300 MB and the database under 1.2 GB is as expected.
- `df -h /` and `docker system df`: disk use should grow slowly (the media is in R2).
- `free -m`: the swap should be almost unused.
- The write time in the app (a change should reach a second device within a few seconds).

Raise the memory limits in `docker-compose.yml` or move to a larger plan if the database nears its
limit or the swap is in constant use. Past roughly ten people writing at once the limit is the
design (all writes pass through one counter row), not the machine.

## What was not checked

The compose file, the Caddyfile and the release workflow were written without Docker, Caddy or GitHub
Actions on the development machine: only their syntax and the variables they use were checked. Before
trusting the setup run the checks it will meet anyway: `docker compose config` and
`docker run --rm -v $PWD/Caddyfile:/etc/caddy/Caddyfile -e WEB_HOST=calmnote.me -e API_HOST=api.calmnote.me -e ACME_EMAIL=you@example.com caddy:2.10-alpine caddy validate --config /etc/caddy/Caddyfile`
on the server, and a restore from a real backup. The API's R2 code ran against a stand-in S3
service, never against a real R2 bucket; `api admin storage-check` is the first real test.
