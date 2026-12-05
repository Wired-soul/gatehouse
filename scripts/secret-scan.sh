#!/usr/bin/env bash
# Grep the worktree for keys and tokens. No network. No external service.
# Portable bash for macOS and Linux (bash 3.2+).
# Does not detect names, phone numbers, or street addresses. Read the diff.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

files=()
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  while IFS= read -r -d '' f; do
    files+=("$f")
  done < <(git ls-files -co --exclude-standard -z)
else
  while IFS= read -r -d '' f; do
    files+=("${f#./}")
  done < <(find . -type f -not -path './.git/*' -print0)
fi

if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  if git ls-files --error-unmatch -- .env >/dev/null 2>&1; then
    echo "sensitive file tracked: .env" >&2
    exit 1
  fi
fi

# High-confidence token shapes. The patterns are stored so this file does not
# contain a literal key.
patterns=(
  'AKIA[0-9A-Z]{16}'
  'ghp_[A-Za-z0-9]{20,}'
  'github_pat_[A-Za-z0-9_]{20,}'
  'xox[baprs]-[A-Za-z0-9-]{10,}'
  'sk_live_[A-Za-z0-9]{10,}'
  'sk_test_[A-Za-z0-9]{10,}'
  'AIza[0-9A-Za-z_-]{30,}'
  'sk-[A-Za-z0-9]{20,}'
  '-----BEGIN [A-Z ]*PRIVATE KEY-----'
)

# Assignment of a long value. Placeholders below are ignored.
assign_re='(api[_-]?key|apikey|secret|access[_-]?token|auth[_-]?token|password|passwd|private[_-]?key)[[:space:]]*[:=][[:space:]]*['\''"]?[A-Za-z0-9_+/.-]{20,}'
email_re='[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'

is_placeholder() {
  local value
  value="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  case "$value" in
    change-me|changeme|change_me|placeholder|example|your-password|your-token|your-key|todo|password|secret|none|null)
      return 0
      ;;
  esac
  return 1
}

findings=0
scanned=0

for f in "${files[@]}"; do
  [[ -f "$f" ]] || continue
  case "$f" in
    SPEC.md|docs/SPEC.md) continue ;;
    *.png|*.jpg|*.jpeg|*.gif|*.webp|*.pdf|*.zip|*.gz|*.woff|*.woff2|*.ico) continue ;;
  esac
  size="$(wc -c < "$f" | tr -d '[:space:]')"
  if [[ "$size" -gt 1048576 ]]; then
    echo "skip large file: $f" >&2
    continue
  fi
  base="$(basename "$f")"
  case "$base" in
    .env|.env.local|.env.production|id_rsa|id_dsa|id_ecdsa|id_ed25519|*.pem|*.p12|*.pfx)
      echo "sensitive file: $f"
      findings=$((findings + 1))
      ;;
  esac
  scanned=$((scanned + 1))

  pat=""
  for pat in "${patterns[@]}"; do
    hits="$(grep -I -n -E -e "$pat" -- "$f" || true)"
    if [[ -n "$hits" ]]; then
      printf '%s\n' "$hits" | while IFS= read -r line; do
        printf 'token %s:%s\n' "$f" "$line"
      done
      findings=$((findings + 1))
    fi
  done

  hits="$(grep -I -n -i -E -e "$assign_re" -- "$f" || true)"
  if [[ -n "$hits" ]]; then
    while IFS= read -r line; do
      [[ -n "$line" ]] || continue
      value="$(printf '%s' "$line" | sed -E 's/.*[:=][[:space:]]*['\''"]?//; s/['\''"]$//')"
      if is_placeholder "$value"; then
        continue
      fi
      printf 'assignment %s:%s\n' "$f" "$line"
      findings=$((findings + 1))
    done <<< "$hits"
  fi

  hits="$(grep -I -o -E -e "$email_re" -- "$f" || true)"
  if [[ -n "$hits" ]]; then
    while IFS= read -r addr; do
      [[ -n "$addr" ]] || continue
      domain="$(printf '%s' "$addr" | awk -F@ '{ print tolower($2) }')"
      case "$domain" in
        example.com|example.org|example.net|localhost|test.invalid) continue ;;
      esac
      printf 'email %s: %s\n' "$f" "$addr"
      findings=$((findings + 1))
    done <<< "$hits"
  fi
done

if [[ "$findings" -ne 0 ]]; then
  echo "secret-scan: FAIL (${findings} hit groups)" >&2
  exit 1
fi
echo "secret-scan: ok (${scanned} files)"
