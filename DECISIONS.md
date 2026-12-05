Canonical list. `docs/DECISIONS.md` entries are merged here for submission.

# Decisions

Judgment calls where the spec or addenda were silent, or where harness templates needed adapting. Status is accepted unless noted.

## Config / runtime

### D1. Stack: TypeScript, Fastify, Postgres

- **Spec left open:** Language, framework, and database.
- **Chosen:** Node 22, Fastify 5, `pg`, Postgres 16. One app process; no Redis, queues, or object storage. Covers (bytes), idempotency, rate limits, and webhook outbox live in Postgres.
- **Why:** Kickoff direction; harness allows only `app` + `db`; ordinary libraries and `node --test`.
- **Cite:** `package.json`, `Dockerfile`, `docker-compose.yml`, `docs/DECISIONS.md` D1.

### D2. Health route and compose healthcheck

- **Spec left open:** Templates used `/health`; Gatehouse names `/api/health`.
- **Chosen:** `GET /api/health` → `200 {"status":"ok"}`. Compose healthcheck and `HEALTH_URL` use `http://127.0.0.1:8080/api/health`. Server listens only after Postgres accepts connections.
- **Cite:** `src/routes/health.ts`, `src/server.ts`, `docker-compose.yml`.

### D6 / D17. Compose: no `.env` required; fixed container PORT

- **Spec left open:** Clean-clone `docker compose up` with no other setup; host `PORT` remapping.
- **Chosen:** Drop `env_file` entirely; every var uses `${VAR:-default}` (password default `change-me`). App `environment.PORT` is fixed `"8080"`; `ports` is `"${PORT:-8080}:8080"`. Both services `restart: unless-stopped`. `TZ=UTC` on app and db. Keep `curl` in the image for healthcheck.
- **Why:** Judges need zero setup; host `PORT=18080` must not change the in-container listen port.
- **Cite:** `docker-compose.yml`, `.env.example`.

### D7. Postgres port only in test compose override

- **Chosen:** Main compose does not publish `5432`. `docker-compose.test.yml` adds `5432:5432`. `npm run test:db` starts db with both files.
- **Cite:** `docker-compose.yml`, `docker-compose.test.yml`, `package.json`.

### D14. DATABASE_URL required in process env

- **Chosen:** `loadConfig` / `createApp` require `DATABASE_URL`. Tests set it via `test/setup-env.ts`. Compose injects the URL so `docker compose up` needs no `.env`.
- **Cite:** `src/config.ts`, `src/app.ts`, `test/setup-env.ts`.

### D15 (runtime). Listen host, timeouts, and pool bounds

- **Chosen:** Listen `0.0.0.0`; Fastify `requestTimeout` 30s; pool `max` 20, connect timeout 10s, `statement_timeout` 15s, session `TIME ZONE` UTC.
- **Cite:** `src/server.ts`, `src/app.ts`, `src/db.ts`.

### D5. secret-scan skips verbatim SPEC files

- **Chosen:** Skip `SPEC.md` and `docs/SPEC.md` in `scripts/secret-scan.sh` (spec contains a public organizer email).
- **Cite:** `scripts/secret-scan.sh`.

### D15 (headers). Security headers via onSend

- **Chosen:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` on every response; `Cache-Control: no-store` only when the request carried `Authorization`.
- **Cite:** `src/app.ts`, `test/security-headers.test.ts`.

## Auth

### D4 / D8. Opaque bearer sessions and argon2id

- **Chosen:** argon2id passwords. Random opaque bearers stored as SHA-256 hashes in `sessions` with 24h `expires_at`. Logout deletes the session row.
- **Cite:** `src/auth/*`, `src/routes/auth.ts`.

### D11. Login rate limit: block at 10 stored failures

- **Chosen:** After **10** in-window failures for one lowercased email, further attempts (including the correct password) return **429** `rate_limited`. Atomic `INSERT … ON CONFLICT DO UPDATE … RETURNING`.
- **Cite:** `src/auth/rate-limit.ts`, `test/auth.test.ts`.

### D9a (auth hardening). Dummy verify and error codes

- **Chosen:** Login always runs `argon2.verify` (dummy hash if user missing). Malformed JSON → 400. Unhandled 500 uses `internal_error`. Dockerfile uses `npm ci`.
- **Cite:** `src/routes/auth.ts`, `src/app.ts`, `Dockerfile`.

### D18 (email). Lowercase only, no trim

- **Chosen:** `normalizeEmail` lowercases; leading/trailing whitespace is not stripped and fails shape checks.
- **Cite:** `src/validate.ts`, `test/auth.test.ts`.

## Orgs

### D9a (orgs). Authz before validation on member mutate

- **Chosen:** PATCH/DELETE members: auth → requireOwner → validate (401 → 404 → 403 → 400 → 409).
- **Cite:** `src/routes/orgs.ts`.

### D16 (orgs). Last-owner demotion under lock

- **Chosen:** Lock memberships for the org with `SELECT … FOR UPDATE` before demote/remove checks.
- **Cite:** `src/routes/orgs.ts`.

### Flat org list items

- **Chosen:** `GET /api/orgs` returns `{items:[{id,name,slug,role,created_at},…], next_cursor}` (flat member fields, not nested `org`).
- **Cite:** `src/routes/orgs.ts`.

## Teams (Addendum A)

### D13. Addendum A open readings

- **Chosen:** Root depth = 1, max = 5. Depth after reparent is max depth of the moved subtree. Staff in zero teams see all org events; staff in ≥1 team see null-team events plus subtree events only. `webhooks.owner_user_id` NULL = org-wide owner webhook; non-null = lead-owned. Removing org membership deletes that user’s `team_members` rows for the org.
- **Cite:** `src/orgs/teams-access.ts`, `docs/ADDENDUM-A.md`.

## Events

### D10. Luxon for event local times

- **Chosen:** Luxon. Gap → `invalid_local_time`; fall-back → earliest UTC.
- **Cite:** `src/time/local.ts`.

### D12. Strict JSON integers and unknown fields

- **Chosen:** `requireInt` accepts only integer numbers. `rejectUnknownFields` on write bodies.
- **Cite:** `src/validate.ts`.

### D9. Single migration for remaining domain tables

- **Chosen:** One idempotent `migrate()` creates events through webhook outbox (and teams columns) with FKs/indexes up front.
- **Cite:** `src/migrate.ts`.

### Event cancel cascade

- **Chosen:** Cancel voids non-void tickets, refunds paid ones (ledger + `order.refunded`), cancels pending orders, clears waitlist, then fires `event.cancelled` — all in one transaction.
- **Cite:** `src/routes/events.ts`.

## Orders

### Inventory lock + remaining formula

- **Chosen:** Order create locks ticket types `FOR UPDATE` (ordered by id); `remaining = quantity − sold − held`; oversell → `sold_out`.
- **Cite:** `src/routes/orders.ts`, `src/events/remaining.ts`.

### Idempotency storage and advisory lock

- **Chosen:** Postgres `idempotency_keys` with request hash + stored response; concurrent same user/key → `pg_advisory_xact_lock`. Replay runs **before** `sales_closed` / order-state checks (orders and refunds).
- **Cite:** `src/routes/orders.ts`, `src/routes/refunds.ts`.

### Free orders and hold seconds

- **Chosen:** Zero-total orders insert as `paid` with tickets immediately. Paid holds use `ORDER_HOLD_SECONDS` (default 600).
- **Cite:** `src/routes/orders.ts`, `src/config.ts`.

### Expiry sweeper interval

- **Chosen:** In-process sweeper every 2s; also lazy-expire on pay/cancel. On expire, promote waitlist units if any.
- **Cite:** `src/orders/expire.ts`, `src/server.ts`.

### Mock card numbers

- **Chosen:** `4242424242424242` succeeds; `4000000000000002` → 402 `payment_declined`; else → 400 `invalid_card`.
- **Cite:** `src/routes/orders.ts`.

## Refunds / ledger

### Refund authz and lead scope

- **Chosen:** Org owners refund any visible event order; team leads refund events they lead. Staff without lead → 403; outsiders / invisible → 404. Checked-in tickets → 409 `ticket_checked_in`.
- **Cite:** `src/routes/refunds.ts`.

### Ledger summary

- **Chosen:** Paginated entries plus org-wide `summary` `{gross_cents, refunded_cents, net_cents}` on every page. Lead-scoped visibility for lead callers.
- **Cite:** `src/routes/refunds.ts`.

## Waitlist

### Join-only sales window; promote in txn

- **Chosen:** Join enforces sales window / not-started; leave and `/me` do not. Promote uses `FOR UPDATE SKIP LOCKED` inside the releasing transaction (cancel/expire/refund).
- **Cite:** `src/routes/waitlist.ts`, `src/orders/promote.ts`.

## Check-in / attendees / CSV / covers

### Not shipped at freeze

- **Chosen:** R35 check-in, R36 attendees, R37 CSV import, R38 CSV export, and R39 cover magic-byte PUT/GET are **not** implemented. Upload routes authenticate and enforce size caps, then return 404. Schema retains `cover_bytes` / `cover_content_type` for a future slice.
- **Cite:** `src/routes/uploads.ts`, `README.md` Known limitations.

## Webhooks

### Outbox worker + SSRF rules

- **Chosen:** CRUD for owners; deliveries paginated. Triggering actions enqueue into `webhook_deliveries` in-process; worker uses `SKIP LOCKED`, HMAC signature, no redirects, ≤5 attempts with `WEBHOOK_RETRY_BASE_SECONDS × 2^(n−1)`. URL resolve blocks private/loopback/link-local (`fe80::/10`)/multicast/reserved/benchmarking/documentation unless host is in `WEBHOOK_ALLOWED_HOSTS`. Ticket codes omitted from payloads.
- **Cite:** `src/routes/webhooks.ts`, `src/webhooks/*`.

## Pagination

### Cursor microseconds + HMAC

- **Chosen:** Default limit 50, clamp max 100, reject `limit` &lt; 1 and non-integer limits (`1.5`, `1abc`). Cursor `v1:` + base64url body + HMAC-SHA256 (secret derived at boot from `DATABASE_URL`). Encode `created_at` with Postgres microsecond `to_char` so keyset walks do not repeat rows.
- **Cite:** `src/pagination.ts`, `docs/DECISIONS.md` D16/D18.
