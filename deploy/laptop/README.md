# calmnote on this laptop (until there is a VPS)

The production stack (`../production/docker-compose.yml`) runs here in Docker Desktop, with
`docker-compose.laptop.yml` on top. What is different from the VPS:

- **No ports are opened.** A home connection is behind NAT, often the ISP's own, so the internet
  reaches the laptop through a **Cloudflare Tunnel**. The `cloudflared` container dials out to
  Cloudflare. Cloudflare serves HTTPS for `calmnote.me`, `www.calmnote.me` and `api.calmnote.me`,
  and hands each request to Caddy in plain HTTP inside Docker (see `Caddyfile`).
- **The images are built here** (`calmnote-api:laptop`, `calmnote-web:laptop`), not pulled from
  ghcr.io.
- **Pictures and files stay on the laptop** (`ATTACHMENTS_STORE=fs`, the `attachments` volume)
  until R2 is set up. The backups include them.
- **Backups go to a folder** (`BACKUP_DIR`, default `D:\calmnote-backups`), daily at 03:00 through
  Task Scheduler. Set `BACKUP_COPY_DIR` to a OneDrive or Google Drive folder so a copy leaves the
  laptop: one disk is not a backup.

```
phone, browser ──https──▶ Cloudflare ══tunnel══▶ cloudflared ──http──▶ caddy:80 ──▶ api:8080 ──▶ db
```

## Everyday commands (PowerShell, in this folder)

```powershell
.\calmnote.ps1 ps                 # what runs
.\calmnote.ps1 health             # local API and web, and the public address once the tunnel runs
.\calmnote.ps1 logs api           # or db, caddy, embed, cloudflared
.\calmnote.ps1 update             # after git pull: backup, build, restart
.\calmnote.ps1 backup             # a backup now
.\calmnote.ps1 admin bootstrap --email you@example.com   # the first account (asks for the password)
.\calmnote.ps1 down / up
```

## The first setup (done once)

1. `.\calmnote.ps1 init` creates `.env` and generates `POSTGRES_PASSWORD` and `JWT_SIGNING_KEY`.
   **Copy both into a password manager.** The VPS needs the same two values later.
2. `.\calmnote.ps1 build`, then `.\calmnote.ps1 up`.
3. `.\calmnote.ps1 install-tasks` sets up the daily backup and starts Docker Desktop at sign-in.
4. The Cloudflare Tunnel:
   - In the Cloudflare dashboard, go to Zero Trust > Networks > Tunnels > Create a tunnel >
     Cloudflared and name it `calmnote-laptop`. Copy the token (the long string after `--token`)
     into `.env` as `TUNNEL_TOKEN=...`, then run `.\calmnote.ps1 up`.
   - In the tunnel's **Public hostnames**, add three. Each one has Service type `HTTP` and URL
     `caddy:80`:
     `calmnote.me`, `www.calmnote.me` and `api.calmnote.me`. Cloudflare creates the DNS records
     (proxied, orange cloud). If a record of the same name already exists, delete it first
     (on 2026-12-25 `calmnote.me` already had one).
   - Then `.\calmnote.ps1 health` must show `public api: 200 {"status":"ready"}`.
5. `.\calmnote.ps1 admin bootstrap --email you@example.com` creates the first account (it asks for
   the password twice on the terminal). Without a terminal (remote), pipe one line instead:
   `'the-password' | docker exec -i calmnote-api-1 /api admin bootstrap --email you@example.com`.

## Keeping the laptop up

- Power: on AC power, the laptop never sleeps or hibernates, and closing the lid does nothing
  (`powercfg`, set by setup). Keep it plugged in.
- Docker Desktop starts only after a Windows **sign-in**. After a restart (Windows Update), the
  site is down until someone signs in. Set the active hours in Windows Update, or turn on
  automatic sign-in (`netplwiz`) if the laptop is somewhere safe.
- The containers restart by themselves (`restart: unless-stopped`) when Docker comes back.

## Restoring a backup

```powershell
docker stop calmnote-api-1 calmnote-caddy-1
docker cp D:\calmnote-backups\<time>\db.dump calmnote-db-1:/tmp/db.dump
docker exec calmnote-db-1 sh -c "dropdb -U note note && createdb -U note note && pg_restore --no-owner --no-acl -U note -d note /tmp/db.dump && rm /tmp/db.dump"
docker start calmnote-api-1 calmnote-caddy-1
.\calmnote.ps1 health
```

To get the attachments back, unpack `attachments.tgz` into the `calmnote_attachments` volume:
`docker run --rm -v calmnote_attachments:/v -v D:\calmnote-backups\<time>:/b alpine tar xzf /b/attachments.tgz -C /v`.
The audit replay after a restore is described in `docs/runbook.md`.

## Moving to the VPS later

Follow `docs/deploy-calmnote.md`. Use the same `POSTGRES_PASSWORD` and `JWT_SIGNING_KEY`, then
restore the last backup there. After that, point the DNS at the VPS (or keep the tunnel and run
`cloudflared` on the VPS instead), and stop this stack with `.\calmnote.ps1 down`.
