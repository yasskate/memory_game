#!/usr/bin/env bash
# Runs the server integration tests against a throwaway Postgres in an isolated compose project.
# The tests empty tables, so they never touch the development database. Docker assigns the host
# port, and the trap always tears the test project down, failing if either the tests or the
# cleanup fail.
set -euo pipefail

project="${INTEGRATION_PROJECT:-memo-clash-test}"
export POSTGRES_PORT=0

cleanup() {
  docker compose -p "$project" down -v --remove-orphans >/dev/null 2>&1
}

finish() {
  local status=$?
  if ! cleanup; then
    echo "test-integration: cleanup of the '$project' compose project failed" >&2
    [ "$status" -eq 0 ] && status=1
  fi
  exit "$status"
}
trap finish EXIT

docker compose -p "$project" up -d --wait db
port="$(docker compose -p "$project" port db 5432 | cut -d: -f2)"
export DATABASE_URL="postgres://memory:memory@localhost:${port}/memory_game"

pnpm --filter @memory-game/server db:migrate
pnpm --filter @memory-game/server test:integration
