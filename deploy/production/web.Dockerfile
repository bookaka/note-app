# Caddy with the web version baked in: the files come from `node scripts/build-web.mjs` (with
# WEB_API_URL=https://api.calmnote.me), so build that first; the release workflow does both.
# Build from the repository root:  docker build -f deploy/production/web.Dockerfile .
FROM caddy:2.10-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d
COPY deploy/production/Caddyfile /etc/caddy/Caddyfile
COPY apps/web/dist /srv/web
