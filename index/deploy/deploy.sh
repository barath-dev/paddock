#!/usr/bin/env bash
# Runs ON the VPS, invoked over SSH by .github/workflows/index.yml after it has copied
# docker-compose.yml and this script into /opt/paddock. /opt/paddock/.env (the database
# login) was made once on the server and is never copied or shown.
#
# Expects INDEX_IMAGE, and GHCR_USER / GHCR_TOKEN (the workflow's short-lived GITHUB_TOKEN).
set -euo pipefail
cd /opt/paddock
test -f .env || { echo "/opt/paddock/.env is missing: make the database login first (see index/README.md)"; exit 1; }

echo "▶ Pulling $INDEX_IMAGE"
echo "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USER" --password-stdin >/dev/null
docker compose pull index
docker logout ghcr.io >/dev/null

echo "▶ Starting"
docker compose up -d --wait index
docker compose exec -T index /paddock-index health && echo "index ok"

docker image prune -f >/dev/null
docker compose ps --format "table {{.Service}}\t{{.Status}}"
echo "✔ Deployed"
