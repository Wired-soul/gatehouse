#!/usr/bin/env bash
# Fresh docker compose up, then poll /health.
# Portable bash for macOS and Linux (bash 3.2+).
# Tears the stack down before exit. Exits non-zero on failure.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: ./scripts/check-compose.sh [health-url]

Starts the stack from a clean down, then polls the health URL until HTTP 200
or the timeout. Default URL is http://127.0.0.1:${PORT:-8080}/health.

Env:
  PORT              host port used in the default health URL (default 8080)
  HEALTH_URL        full URL to poll (overrides the default)
  HEALTH_TIMEOUT    seconds to wait (default 90)
  HEALTH_INTERVAL   seconds between tries (default 2)
  COMPOSE_DIR       directory with the compose file (default: repo root)
  COMPOSE_FILE      compose file path, if it is not a default name

The script always runs `docker compose down` on the way out.
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "${COMPOSE_DIR:-$ROOT}"

PORT="${PORT:-8080}"
if [[ $# -ge 1 ]]; then
  HEALTH_URL="$1"
else
  HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:${PORT}/health}"
fi
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-90}"
HEALTH_INTERVAL="${HEALTH_INTERVAL:-2}"

if ! [[ "$HEALTH_TIMEOUT" =~ ^[0-9]+$ ]] || [[ "$HEALTH_TIMEOUT" -lt 1 ]]; then
  echo "HEALTH_TIMEOUT must be a positive integer" >&2
  exit 2
fi
if ! [[ "$HEALTH_INTERVAL" =~ ^[0-9]+$ ]] || [[ "$HEALTH_INTERVAL" -lt 1 ]]; then
  echo "HEALTH_INTERVAL must be a positive integer" >&2
  exit 2
fi

have_compose_file=0
if [[ -n "${COMPOSE_FILE:-}" ]]; then
  if [[ ! -f "$COMPOSE_FILE" ]]; then
    echo "COMPOSE_FILE not found: $COMPOSE_FILE" >&2
    exit 1
  fi
  have_compose_file=1
else
  for name in compose.yaml compose.yml docker-compose.yaml docker-compose.yml; do
    if [[ -f "$name" ]]; then
      have_compose_file=1
      break
    fi
  done
fi
if [[ "$have_compose_file" -eq 0 ]]; then
  echo "No compose file in $PWD. Copy templates/docker-compose.example.yml to docker-compose.yml first." >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required" >&2
  exit 1
fi
if ! command -v docker >/dev/null 2>&1; then
  echo "docker is not installed or not on PATH" >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Start Docker and try again." >&2
  exit 1
fi

if docker compose version >/dev/null 2>&1; then
  compose() { docker compose "$@"; }
elif command -v docker-compose >/dev/null 2>&1; then
  compose() { docker-compose "$@"; }
else
  echo "docker compose is not available" >&2
  exit 1
fi

run_compose() {
  if [[ -n "${COMPOSE_FILE:-}" ]]; then
    compose -f "$COMPOSE_FILE" "$@"
  else
    compose "$@"
  fi
}

started=0
cleanup() {
  if [[ "$started" -eq 1 ]]; then
    printf 'Stopping the compose stack\n'
    run_compose down --remove-orphans || true
  fi
}
trap cleanup EXIT

run_compose down --remove-orphans || true
started=1
if ! run_compose up -d --build; then
  echo "docker compose up failed" >&2
  exit 1
fi

deadline=$((SECONDS + HEALTH_TIMEOUT))
healthy=0
while (( SECONDS < deadline )); do
  if curl -fsS --max-time 5 -o /dev/null "$HEALTH_URL"; then
    healthy=1
    break
  fi
  sleep "$HEALTH_INTERVAL"
done

if [[ "$healthy" -ne 1 ]]; then
  echo "health check failed: $HEALTH_URL" >&2
  run_compose ps || true
  run_compose logs --tail 100 || true
  exit 1
fi

printf 'healthy: %s\n' "$HEALTH_URL"
