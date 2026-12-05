# Gatehouse

Gatehouse is a multi-tenant event ticketing API. Organizations create events and ticket types, attendees buy tickets, owners issue refunds, and staff manage orgs and teams. There is no frontend: clients talk HTTP JSON (and multipart for cover/CSV size gates) to the API. The stack is **Fastify**, **TypeScript**, and **Postgres 16**, running as two Docker Compose services: `app` and `db`.

## Quick start

From a clean clone (no `.env` required; compose supplies defaults):

```bash
docker compose up --build
```

- API base: `http://localhost:8080/api`
- Health: `GET /api/health` → `200 {"status":"ok"}`

Works on macOS (Apple Silicon and Intel), Linux, and Windows with Docker Desktop and WSL2.

Optional local overrides: copy `.env.example` to `.env` (untracked). Compose does **not** use `env_file`; every variable has a `${VAR:-default}` fallback.

## Config

Defaults come from `docker-compose.yml`:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | **Host** publish port (`${PORT:-8080}:8080`). Container always listens on **8080**. |
| `POSTGRES_USER` | `app` | Database user |
| `POSTGRES_PASSWORD` | `change-me` | Database password (override locally; do not commit `.env`) |
| `POSTGRES_DB` | `app` | Database name |
| `DATABASE_URL` | `postgresql://app:change-me@db:5432/app` | App connection string (compose-built from the Postgres vars) |
| `ORDER_HOLD_SECONDS` | `600` | Pending order inventory hold |
| `WEBHOOK_RETRY_BASE_SECONDS` | `2` | Webhook retry backoff base |
| `WEBHOOK_ALLOWED_HOSTS` | _(empty)_ | Comma-separated hostnames exempt from webhook SSRF denylist |

The app process requires `DATABASE_URL` in its environment and fails fast if it is missing. Compose always sets it.

## Architecture

One Node process (`src/server.ts`) waits for Postgres, runs the idempotent migration (`src/migrate.ts`), creates the Fastify app (`src/app.ts`), starts an in-process pending-order expiry sweeper and webhook outbox worker, and listens on `0.0.0.0:8080` in the container.

| Area | Path | Role |
| --- | --- | --- |
| Config / DB | `src/config.ts`, `src/db.ts` | Env parsing, pool, UTC + statement timeout |
| Errors / validation | `src/errors.ts`, `src/validate.ts`, `src/pagination.ts`, `src/ids.ts` | Spec error envelope, strict ints, HMAC-signed cursors, opaque IDs |
| Auth | `src/auth/*`, `src/routes/auth.ts` | argon2id passwords, hashed opaque bearers, login rate limit |
| Orgs | `src/orgs/access.ts`, `src/routes/orgs.ts` | Membership, owner/staff checks, last-owner races; flat `GET /api/orgs` items |
| Teams (Addendum A) | `src/orgs/teams-access.ts`, `src/routes/teams.ts` | Nested team tree, leads, `visibleEvents` / `leadsEvent`; hidden events → **404** |
| Events | `src/time/local.ts`, `src/events/remaining.ts`, `src/routes/events.ts` | Luxon local times / DST, publish/cancel (refunds + webhooks), ticket types |
| Orders | `src/routes/orders.ts`, `src/orders/*` | Hold / pay / cancel, expiry, waitlist promote |
| Refunds / ledger | `src/routes/refunds.ts` | Owner/lead refunds, org ledger + summary |
| Waitlist | `src/routes/waitlist.ts` | Join (sales-window gated) / leave / me; promote on release |
| Webhooks | `src/routes/webhooks.ts`, `src/webhooks/*` | CRUD, SSRF URL rules, signed outbox delivery |
| Uploads | `src/routes/uploads.ts` | Auth + size gate stubs for cover/CSV (then 404; full covers/CSV not shipped) |

**Stock / inventory.** Creating an order locks matching `ticket_types` rows with `SELECT … FOR UPDATE`, computes `remaining` (quantity − sold − held), and rejects oversell with `sold_out`.

**Idempotency.** Order create and refunds require `Idempotency-Key`. Keys live in Postgres; same key + body replays the stored response (including after full refund / after sales close). Concurrent same key takes a transaction advisory lock.

**Ledger.** Payments and refunds append insert-only `ledger_entries`. `GET /api/orgs/{orgId}/ledger` returns paginated entries plus org-wide `summary`.

**Webhooks.** Matching subscriptions are enqueued in the same transaction as the triggering action. An in-process worker delivers signed POSTs with retries; ticket codes are never included in payloads.

**Implemented HTTP surface (high level):** health; auth; orgs/members; teams; org and public events + ticket types; orders (create/pay/cancel/get), me orders/tickets, org orders; refunds; ledger; waitlist join/leave/me; webhooks + deliveries; cover/CSV upload stubs (size + auth only).

More detail: `docs/ARCHITECTURE.md`. Judgment calls: root `DECISIONS.md` (and `docs/DECISIONS.md`). Agent rules: `AGENTS.md` / `HARNESS.md`.

## Testing

Start Postgres with the test override (publishes host `5432`; main compose does **not**):

```bash
docker compose -f docker-compose.yml -f docker-compose.test.yml up -d db
# or: npm run test:db
```

Then:

```bash
npm test
```

`npm test` runs Node’s built-in test runner with `tsx` over `test/**/*.test.ts` (`--test-concurrency=1`). Host-side tests expect Postgres on `127.0.0.1:5432` (defaults via `test/setup-env.ts`).

Harness checks used during slices:

```bash
HEALTH_URL=http://127.0.0.1:8080/api/health ./scripts/check-compose.sh
./scripts/secret-scan.sh
```

## Security notes

- Boundary validation (types, lengths, allowed values, path/query ids).
- Spec authn/authz: Bearer sessions; org outsiders **404**; forbidden on visible resources **403**; teams visibility in `src/orgs/teams-access.ts`.
- Parameterized SQL only; shared-state mutations use transactions and/or row locks.
- Login rate limit: after **10** stored failures for one lowercased email within 60s → **429** `rate_limited`.
- Safe headers: `nosniff`, `no-referrer`, `DENY`; `Cache-Control: no-store` when `Authorization` is present.
- Webhook SSRF denylist includes private, loopback, link-local (`fe80::/10`), multicast, reserved, benchmarking, and documentation ranges.
- Body bounds: JSON 1 048 576 bytes; cover/CSV upload caps 5 242 880 / 1 048 576 after auth.
- Secrets: `.env` untracked; image runs as UID 10001, read-only rootfs, dropped caps; Dockerfile uses `npm ci`.

## Known limitations

Not built in this tree (routes return 404 after auth/size gates where stubs exist, or are absent):

| Gap | Requirement | Notes |
| --- | --- | --- |
| Check-in | R35 | `POST …/check-in` not shipped |
| Attendees list | R36 | `GET …/attendees` not shipped |
| CSV import | R37 | Multipart size gate stub only |
| CSV export | R38 | Not shipped |
| Cover images | R39 | Multipart size gate stub; `cover_bytes` columns exist but no magic-byte PUT/GET |

Also incomplete relative to the full scoring surface: dedicated load-test proof for R44 p95, and polish of README/chat-log packaging beyond this freeze pass.
