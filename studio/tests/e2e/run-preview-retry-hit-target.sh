#!/usr/bin/env bash
# Run the browser regression against the built Studio on a disposable local stack.
set -euo pipefail
cd "$(dirname "$0")/../../.."

# Only the repository's dev fixtures are used; never load a real deployment's .env.
while IFS='=' read -r key value; do
  case "$key" in
    POSTGRES_DB|POSTGRES_USER|POSTGRES_PASSWORD|S3_BUCKET|S3_ACCESS_KEY_ID|S3_SECRET_ACCESS_KEY)
      export "$key=$value" ;;
  esac
done < deploy/.env.example
export PORT=54610 BIND_HOST=127.0.0.1
export APP_PUBLIC_ORIGIN="http://127.0.0.1:$PORT" PREVIEW_PUBLIC_ORIGIN="http://localhost:$PORT"
export POSTGRES_PORT=54611 S3_API_PORT=54613 S3_CONSOLE_PORT=54614
export DATABASE_URL="postgres://$POSTGRES_USER:$POSTGRES_PASSWORD@127.0.0.1:$POSTGRES_PORT/$POSTGRES_DB"
export REDIS_URL=redis://127.0.0.1:54612 REDIS_CACHE_URL=
export S3_ENDPOINT="http://127.0.0.1:$S3_API_PORT" S3_PUBLIC_ENDPOINT="http://127.0.0.1:$S3_API_PORT"
export NODE_ENV=development AUTH_MODE=dev MODEL_GATEWAY_MODE=mock WORKER_ROLE=api
export CATALOG_SYNC_FETCH_REMOTE=false OPENMOTION_TELEMETRY=0 OPENMOTION_TRACKING_ENABLED=0 STUDIO_URL="$APP_PUBLIC_ORIGIN"

test -f studio/build/index.html
scratch=$(mktemp -d)
cat > "$scratch/redis.yml" <<'YAML'
services:
  redis:
    ports:
      - "127.0.0.1:54612:6379"
YAML
compose=(docker compose --env-file deploy/.env.example -p "preview-retry-$$" -f deploy/docker-compose.yml -f "$scratch/redis.yml")
api_pid=
cleanup() {
  if [[ -n "$api_pid" ]]; then
    kill "$api_pid" 2>/dev/null || true
    wait "$api_pid" 2>/dev/null || true
  fi
  "${compose[@]}" down --volumes || true
  rm -rf "$scratch"
}
trap cleanup EXIT

"${compose[@]}" up -d --wait postgres redis s3
node --env-file=deploy/.env.example --experimental-strip-types src/db/migrate.ts
node --env-file=deploy/.env.example --experimental-strip-types scripts/init-s3.ts
node --env-file=deploy/.env.example --experimental-strip-types scripts/sync-catalog-cas.ts --template openmotion-welcome
node --env-file=deploy/.env.example --experimental-strip-types src/entrypoints/api.ts > "$scratch/api.log" 2>&1 &
api_pid=$!
curl --fail --silent --show-error --retry 60 --retry-connrefused --retry-delay 1 --max-time 2 "$STUDIO_URL/api/health/live" > /dev/null
node studio/tests/e2e/preview-retry-hit-target.mjs
