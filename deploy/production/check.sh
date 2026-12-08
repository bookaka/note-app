#!/usr/bin/env bash
# Looks at the server every few minutes and says so when something needs a person:
#   - a container uses more than ALERT_MEM_PERCENT of its memory limit (the 4 GB machine is tight:
#     the embedding service is the big one)
#   - the disk is fuller than ALERT_DISK_PERCENT
#   - a container that should be healthy is not
#   - the notes chat used more than ALERT_AI_REQUESTS_PER_DAY requests today (a cost that grew by itself,
#     or someone using it in a loop); each request is one call of the Gemini API
# It prints each problem, calls ALERT_WEBHOOK_URL when there is one (Slack and Discord both read the
# message), and exits 1 so systemd shows the run as failed. Silent and exit 0 when all is well.
# Run it from this directory (the systemd timer in ./systemd does):  ./check.sh
set -uo pipefail
cd "$(dirname "$0")"

envval() { grep -E "^$1=" .env 2>/dev/null | head -n1 | cut -d= -f2- || true; }
num() { case "$1" in '' | *[!0-9]*) echo "check: $2 must be a number, got '$1'" >&2; exit 2 ;; esac; }

mem=$(envval ALERT_MEM_PERCENT); mem=${mem:-85}
disk=$(envval ALERT_DISK_PERCENT); disk=${disk:-85}
ai=$(envval ALERT_AI_REQUESTS_PER_DAY); ai=${ai:-1000}
hook=$(envval ALERT_WEBHOOK_URL)
num "$mem" ALERT_MEM_PERCENT; num "$disk" ALERT_DISK_PERCENT; num "$ai" ALERT_AI_REQUESTS_PER_DAY

problems=()

# memory: docker prints "<name> <percent of the limit>", e.g. "calmnote-embed-1 91.40%"
while read -r name pct; do
  [ -n "$name" ] || continue
  used=${pct%%.*}; used=${used%\%}
  [ "${used:-0}" -ge "$mem" ] && problems+=("memory: $name uses $pct of its limit (alert at ${mem}%)")
done < <(docker stats --no-stream --format '{{.Name}} {{.MemPerc}}' 2>/dev/null)

# disk of the root file system
used=$(df --output=pcent / | tail -n1 | tr -dc '0-9')
[ "${used:-0}" -ge "$disk" ] && problems+=("disk: / is ${used}% full (alert at ${disk}%)")

# health: every container with a health check must be healthy
while read -r name health; do
  [ -n "$name" ] || continue
  [ "$health" = "healthy" ] || problems+=("health: $name is $health")
done < <(docker ps --format '{{.Names}}' | while read -r n; do
  h=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$n" 2>/dev/null)
  [ -n "$h" ] && echo "$n $h"
done)

# the chat's requests today (UTC day, as the server counts them)
reqs=$(docker compose exec -T db psql -U note -d note -tAc \
  "SELECT COALESCE(sum(requests), 0) FROM ai_usage WHERE day = (now() AT TIME ZONE 'UTC')::date" 2>/dev/null | tr -dc '0-9')
[ "${reqs:-0}" -ge "$ai" ] && problems+=("ai: ${reqs} chat requests today (alert at ${ai})")

[ "${#problems[@]}" -eq 0 ] && exit 0

msg="calmnote.me: $(printf '%s; ' "${problems[@]}")"
echo "$msg" >&2
if [ -n "$hook" ]; then
  esc=${msg//\/\\}; esc=${esc//\"/\\\"}
  curl -fsS --max-time 15 -H 'Content-Type: application/json' \
    -d "{\"text\":\"$esc\",\"content\":\"$esc\"}" "$hook" >/dev/null || echo "check: the alert could not be sent" >&2
fi
exit 1
