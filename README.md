# Gatehouse

Gatehouse is a multi-tenant event ticketing API. Organizations create events and ticket types, attendees buy tickets, and staff manage orgs and teams. There is no frontend: clients talk HTTP JSON (and multipart for upload size gates) to the API. The stack is **Fastify**, **TypeScript**, and **Postgres 16**, running as two Docker Compose services: `app` and `db`.

## Quick start

From the repo root (no `.env` required; compose supplies defaults):

```bash
docker compose up --build
```

- API base: `http://localhost:8080/api`
- Health: `GET /api/health` → `200 {"status":"ok"}`

Works on macOS (Apple Silicon and Intel), Linux, and Windows with Docker Desktop and WSL2.

Optional local overrides: copy `.env.example` to `.env` (untracked). Compose still starts with zero setup when `.env` is absent.

## Config

Defaults come from `docker-compose.yml`:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | Host and container listen port |
| `POSTGRES_USER` | `app` | Database user |
| `POSTGRES_PASSWORD` | `change-me` | Database password (override locally; do not commit `.env`) |
| `POSTGRES_DB` | `app` | Database name |
| `DATABASE_URL` | `postgresql://app:change-me@db:5432/app` | App connection string (compose-built from the Postgres vars) |
| `ORDER_HOLD_SECONDS` | `600` | Pending order inventory hold |
| `WEBHOOK_RETRY_BASE_SECONDS` | `2` | Reserved for webhook retry backoff (env parsed; delivery worker not shipped yet) |
| `WEBHOOK_ALLOWED_HOSTS` | _(empty)_ | Comma-separated hostnames reserved for webhook SSRF exemptions |

The app process requires `DATABASE_URL` in its environment and fails fast if it is missing. Compose always sets it.

## Architecture

One Node process (`src/server.ts`) waits for Postgres, runs the idempotent migration (`src/migrate.ts`), creates the Fastify app (`src/app.ts`), starts an in-process pending-order expiry sweeper (`src/orders/expire.ts`), and listens on `0.0.0.0:$PORT`.

| Area | Path | Role |
| --- | --- | --- |
| Config / DB | `src/config.ts`, `src/db.ts` | Env parsing, pool, UTC + statement timeout |
| Errors / validation | `src/errors.ts`, `src/validate.ts`, `src/pagination.ts`, `src/ids.ts` | Spec error envelope, strict ints, unknown-field rejection, cursor pagination, opaque IDs |
| Auth | `src/auth/*`, `src/routes/auth.ts` | argon2id passwords, hashed opaque bearers, login rate limit |
| Orgs | `src/orgs/access.ts`, `src/routes/orgs.ts` | Membership, owner/staff checks, last-owner races |
| Teams (Addendum A) | `src/orgs/teams-access.ts`, `src/routes/teams.ts` | Nested team tree, leads, `visibleEvents` / `leadsEvent`; hidden events → **404**, visible but forbidden → **403** |
| Events | `src/time/local.ts`, `src/events/remaining.ts`, `src/routes/events.ts` | Luxon local times / DST, publish/cancel, ticket types, `remaining` |
| Orders | `src/routes/orders.ts`, `src/orders/*` | Hold / pay / cancel, expiry, waitlist promote helper |
| Uploads | `src/routes/uploads.ts` | Auth + size gate stubs for cover/CSV (then 404 until those slices land) |

**Stock / inventory.** Creating an order locks matching `ticket_types` rows with `SELECT … FOR UPDATE` inside a transaction, computes `remaining` (quantity − sold − held), and rejects oversell with `sold_out`. Pay and cancel also lock the order row with `FOR UPDATE`.

**Idempotency.** `POST /api/events/{eventId}/orders` requires an `Idempotency-Key` header. Keys are stored in Postgres (`idempotency_keys`) with a request hash; same key + body replays the stored response; same key + different body → `409 idempotency_conflict`. Concurrent creates for one user/key take a transaction advisory lock.

**Ledger.** Paying an order appends a `payment` row to `ledger_entries` in the same transaction. Entries are insert-only in application code (no update/delete paths). There is no ledger list route yet.

**Webhooks.** Tables `webhooks` and `webhook_deliveries` exist in the schema for a future outbox worker. No webhook routes or delivery worker run in this tree.

**Implemented HTTP surface (high level):** health; auth register/login/logout/me; orgs and members; teams and team members; org and public events + ticket types; orders (create/pay/cancel/get), `GET /api/me/orders`, `GET /api/me/tickets`, `GET /api/orgs/{orgId}/orders`; cover/CSV upload stubs as above.

## Testing

```bash
npm run test:db   # publishes Postgres 5432 via docker-compose.test.yml
npm test
```

Equivalent db start:

```bash
docker compose -f docker-compose.yml -f docker-compose.test.yml up -d db
```

`npm test` runs Node’s built-in test runner with `tsx` over `test/**/*.test.ts` (`--test-concurrency=1`). Host-side tests expect Postgres on `127.0.0.1:5432` (defaults via `test/setup-env.ts`). The judge compose file does **not** publish 5432.

Harness checks used during slices:

```bash
HEALTH_URL=http://127.0.0.1:8080/api/health ./scripts/check-compose.sh
./scripts/secret-scan.sh
```

## Security notes

Items below are enforced in code on this tree:

- Boundary validation (types, lengths, allowed values, path/query ids) via `src/validate.ts` and route handlers.
- Spec authn/authz: Bearer sessions; org outsiders get **404**; forbidden actions on visible resources get **403**; teams visibility in `src/orgs/teams-access.ts`.
- Parameterized SQL only (`pg` placeholders).
- Shared-state mutations (inventory, last owner, team reparent, idempotent order create) use transactions and/or row locks.
- Login rate limit: after **10** stored failures for one lowercased email within 60s, further attempts return **429** `rate_limited` (`src/auth/rate-limit.ts`).
- Stable JSON error bodies; no stack traces, file paths, or SQL text in client responses.
- Body bounds: JSON 1 048 576 bytes; cover/CSV upload caps 5 242 880 / 1 048 576 after auth.
- Secrets: `.env` untracked; compose defaults for local/judge use; image runs as UID 10001, read-only rootfs, dropped caps.
- Dependency versions pinned in `package.json` / lockfile; Dockerfile uses `npm ci`.

## Known limitations

TODO: filled from COVERAGE.md at final push.
