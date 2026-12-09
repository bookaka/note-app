#!/usr/bin/env bash
# Daily backup of the note database and the audit file to a Cloudflare R2 bucket of its own.
# Run it from this directory on the server (the systemd timer in ./systemd does):  ./backup.sh
#
# What goes up, in one folder per run (<bucket>/<UTC time>/):
#   db.dump     pg_dump --format=custom (restore with pg_restore)
#   audit.log   the audit lines a restore replays to re-apply revokes, removals and purges
#   SHA256SUMS  checksums of both
# Pictures and files are not here: they are in their own R2 bucket already.
# Folders older than BACKUP_KEEP_DAYS (default 30) are deleted at the end.
set -euo pipefail
cd "$(dirname "$0")"

# Read single values from .env without running it (a value may hold any character).
envval() { grep -E "^$1=" .env | head -n1 | cut -d= -f2- || true; }

account=$(envval R2_ACCOUNT_ID)
bucket=$(envval BACKUP_R2_BUCKET)
key=$(envval BACKUP_R2_ACCESS_KEY_ID)
secret=$(envval BACKUP_R2_SECRET_ACCESS_KEY)
keep=$(envval BACKUP_KEEP_DAYS)
ping=$(envval BACKUP_PING_URL)
keep=${keep:-30}
for v in account bucket key secret; do
  [ -n "${!v}" ] || { echo "backup: $v is empty (see .env.example)" >&2; exit 2; }
done
case "$keep" in '' | *[!0-9]*) echo "backup: BACKUP_KEEP_DAYS must be a number" >&2; exit 2 ;; esac
[ "$keep" -ge 7 ] || { echo "backup: BACKUP_KEEP_DAYS below 7 would leave too little to go back to" >&2; exit 2; }

stamp=$(date -u +%Y%m%dT%H%M%SZ)
work=$(mktemp -d)
chmod 700 "$work"
trap 'rm -rf "$work"' EXIT

echo "backup: dumping the database"
docker compose exec -T db pg_dump --format=custom --no-owner --no-acl -U note -d note >"$work/db.dump"
# a dump that cannot be listed cannot be restored: stop here rather than upload it
docker compose exec -T db pg_restore --list <"$work/db.dump" >/dev/null
[ "$(stat -c %s "$work/db.dump")" -gt 1024 ] || { echo "backup: the dump is suspiciously small" >&2; exit 1; }

echo "backup: copying the audit file"
docker compose cp api:/var/log/note/audit.log "$work/audit.log" 2>/dev/null || : >"$work/audit.log"

(cd "$work" && sha256sum db.dump audit.log >SHA256SUMS)

# The keys go in through a file, not the command line (a command line shows in `ps`).
envfile="$work/rclone.env"
umask 077
cat >"$envfile" <<ENV
RCLONE_CONFIG_R2_TYPE=s3
RCLONE_CONFIG_R2_PROVIDER=Cloudflare
RCLONE_CONFIG_R2_ACCESS_KEY_ID=$key
RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=$secret
RCLONE_CONFIG_R2_ENDPOINT=https://$account.r2.cloudflarestorage.com
RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
ENV
rclone() { docker run --rm --env-file "$envfile" -v "$work:/data:ro" rclone/rclone:1.68.2 "$@"; }

echo "backup: uploading to $bucket/$stamp/"
rclone copy /data "R2:$bucket/$stamp/" --exclude rclone.env --checksum
echo "backup: checking what arrived"
rclone check /data "R2:$bucket/$stamp/" --exclude rclone.env --one-way

echo "backup: removing folders older than $keep days"
rclone delete "R2:$bucket/" --min-age "${keep}d" --rmdirs

[ -z "$ping" ] || curl -fsS -m 10 --retry 3 "$ping" >/dev/null || echo "backup: the ping address could not be reached (the backup itself is fine)" >&2
echo "backup: done $stamp"
