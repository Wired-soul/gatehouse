#!/usr/bin/env bash
# Parallel curl against a URL. Prints status code counts.
# Portable bash for macOS and Linux (bash 3.2+).
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: ./scripts/load-check.sh URL [concurrency] [requests]

Fires requests at URL with up to `concurrency` curls in flight.
Prints one line per status code: "<code> <count>".
Connection failures are code 000.
Exits 1 when any code is outside 2xx and 3xx.

Env: LOAD_URL, LOAD_CONCURRENCY (default 10), LOAD_REQUESTS (default 50).
Caps: concurrency <= 50, requests <= 1000.
Refuses hosts other than localhost unless ALLOW_REMOTE_LOAD=1.
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

URL="${LOAD_URL:-}"
CONCURRENCY="${LOAD_CONCURRENCY:-10}"
REQUESTS="${LOAD_REQUESTS:-50}"
if [[ $# -ge 1 ]]; then URL="$1"; fi
if [[ $# -ge 2 ]]; then CONCURRENCY="$2"; fi
if [[ $# -ge 3 ]]; then REQUESTS="$3"; fi

if [[ -z "$URL" ]]; then
  usage >&2
  exit 2
fi
if ! [[ "$URL" =~ ^https?:// ]]; then
  echo "URL must start with http:// or https://" >&2
  exit 2
fi
if ! [[ "$CONCURRENCY" =~ ^[0-9]+$ ]] || [[ "$CONCURRENCY" -lt 1 || "$CONCURRENCY" -gt 50 ]]; then
  echo "concurrency must be an integer from 1 to 50" >&2
  exit 2
fi
if ! [[ "$REQUESTS" =~ ^[0-9]+$ ]] || [[ "$REQUESTS" -lt 1 || "$REQUESTS" -gt 1000 ]]; then
  echo "requests must be an integer from 1 to 1000" >&2
  exit 2
fi
if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required" >&2
  exit 1
fi

host="$(printf '%s' "$URL" | awk -F/ '{ print $3 }' | awk -F: '{ print $1 }')"
case "$host" in
  localhost|127.0.0.1|0.0.0.0|"[::1]"|::1|host.docker.internal) ;;
  *)
    if [[ "${ALLOW_REMOTE_LOAD:-}" != "1" ]]; then
      echo "Refusing to load-test ${host}. Set ALLOW_REMOTE_LOAD=1 to override." >&2
      exit 2
    fi
    ;;
esac

tmp="$(mktemp -d "${TMPDIR:-/tmp}/load-check.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

base=$((REQUESTS / CONCURRENCY))
extra=$((REQUESTS % CONCURRENCY))
n=0
while [[ "$n" -lt "$CONCURRENCY" ]]; do
  count="$base"
  if [[ "$n" -lt "$extra" ]]; then
    count=$((count + 1))
  fi
  if [[ "$count" -gt 0 ]]; then
    (
      k=0
      while [[ "$k" -lt "$count" ]]; do
        code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$URL" 2>/dev/null || true)"
        if [[ -z "$code" || "$code" == "000" ]]; then
          code="000"
        fi
        printf '%s\n' "$code"
        k=$((k + 1))
      done
    ) > "$tmp/worker-$n" &
  fi
  n=$((n + 1))
done
wait || true

shopt -s nullglob
parts=("$tmp"/worker-*)
shopt -u nullglob
if [[ "${#parts[@]}" -eq 0 ]]; then
  echo "load check produced no results" >&2
  exit 1
fi

printf 'status count\n'
bad=0
while read -r status count; do
  printf '%s %s\n' "$status" "$count"
  case "$status" in
    2??|3??) ;;
    *) bad=$((bad + count)) ;;
  esac
done < <(sort "${parts[@]}" | uniq -c | awk '{ print $2, $1 }')

if [[ "$bad" -ne 0 ]]; then
  echo "load check: ${bad} non-success responses" >&2
  exit 1
fi
echo "load check: ok"
