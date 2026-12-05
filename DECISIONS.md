Canonical list. docs/DECISIONS.md entries are merged here.

# Decisions

Judgment calls where the spec or addenda were silent, or where harness templates needed adapting. Status is accepted unless noted.

## Config / runtime

### D1. Stack: TypeScript, Fastify, Postgres

- **Spec left open:** Language, framework, and database.
- **Chosen:** Node 22, Fastify 5, `pg`, Postgres 16. One app process; no Redis, queues, or object storage. Covers, idempotency, rate limits, and webhook outbox state live in Postgres when used.
- **Why:** User kickoff direction; harness allows only `app` + `db` containers; ordinary libraries and `node --test`.
- **Cite:** `package.json`, `Dockerfile`, `docker-compose.yml`, `docs/DECISIONS.md` D1.

### D2. Health route and compose healthcheck

- **Spec left open:** Harness templates used `/health`; Gatehouse names `/api/health`.
- **Chosen:** Implement `GET /api/health` → `200 {"status":"ok"}`. Compose healthcheck and `HEALTH_URL` use `http://127.0.0.1:8080/api/health`. Server listens only after Postgres accepts connections.
- **Why:** Match the scored runtime contract.
- **Cite:** `src/routes/health.ts`, `src/server.ts`, `docker-compose.yml`.

### D6. Compose works with no `.env`

- **Spec left open:** Submission requires `docker compose up` with no other setup; templates required a present env file / password.
- **Chosen:** Default `POSTGRES_PASSWORD` to `change-me` on db and in app `DATABASE_URL`. `env_file: { path: .env, required: false }`. Keep `curl` in the runtime image for the healthcheck.
- **Why:** Clean clone starts with zero setup; local `.env` can still override.
- **Cite:** `docker-compose.yml`, `.env.example`.

### D7. Postgres port only in test compose override

- **Spec left open:** How host-side tests reach Postgres without exposing it to judges.
- **Chosen:** Main `docker-compose.yml` does not publish `5432`. `docker-compose.test.yml` adds `5432:5432`. `npm run test:db` starts db with both files.
- **Why:** Judges see only host port 8080; developers can run `npm test` against published Postgres.
- **Cite:** `docker-compose.yml`, `docker-compose.test.yml`, `package.json`.

### D14. DATABASE_URL required in process env (no hardcoded fallback)

- **Spec left open:** Where the app gets its connection string; risk of baked-in URLs.
- **Chosen:** `loadConfig` / `createApp` require `DATABASE_URL`. Tests set it via `test/setup-env.ts` (or the shell). Compose still injects the URL so `docker compose up` needs no `.env`.
- **Why:** Fail fast on misconfiguration; judges using compose are unaffected.
- **Cite:** `src/config.ts`, `src/app.ts`, `test/setup-env.ts`.

### D15. Listen host, timeouts, and pool bounds

- **Spec left open:** Bind address, request/DB timeouts, pool size.
- **Chosen:** Listen `0.0.0.0`; Fastify `requestTimeout` 30s; pool `max` 20, connect timeout 10s, `statement_timeout` 15s, session `TIME ZONE` UTC.
- **Why:** Containers need a non-loopback bind; bound work under concurrency without hanging forever.
- **Cite:** `src/server.ts`, `src/app.ts`, `src/db.ts`.

### D5. secret-scan skips verbatim SPEC files

- **Spec left open:** Spec contains a public organizer email that trips the scanner.
- **Chosen:** Skip `SPEC.md` and `docs/SPEC.md` in `scripts/secret-scan.sh`. Spec text stays verbatim.
- **Why:** Keep scored text exact without disabling the scanner elsewhere.
- **Cite:** `scripts/secret-scan.sh`.

## Auth

### D4 / D8. Opaque bearer sessions and argon2id

- **Spec left open:** Token shape; hash algorithm among bcrypt/scrypt/argon2; how logout works.
- **Chosen:** argon2id passwords. Random opaque bearers stored as SHA-256 hashes in `sessions` with 24h `expires_at`. Logout deletes the session row.
- **Why:** Supports revocation and 24h expiry; argon2id is a listed slow hash.
- **Cite:** `src/auth/password.ts`, `src/auth/session.ts`, `src/auth/tokens.ts`, `src/routes/auth.ts`.

### D11. Login rate limit: block at 10 stored failures

- **Spec left open:** “More than 10 failed logins … within 60 seconds” — block after 11 recorded failures, or once 10 are stored.
- **Chosen:** Lowercased email key in `login_rate_limits`. After **10** in-window failures, further attempts (including the correct password) return **429** `rate_limited` and do not reset the counter. Failures use a single `INSERT … ON CONFLICT DO UPDATE … RETURNING` so concurrent bad logins serialize on the row. Successful login does not clear the window (time-based unblock).
- **Why:** Matches the reading “more than 10” as the 11th attempt blocked; atomic counter prevents races under the cap.
- **Cite:** `src/auth/rate-limit.ts`, `src/routes/auth.ts`, `test/auth.test.ts`.

### D9a (auth hardening). Dummy verify and error codes

- **Spec left open:** Timing/oracle on unknown emails; which code for unhandled 500s.
- **Chosen:** Login always runs `argon2.verify` against a dummy hash when the user is missing. Malformed JSON → 400. Unhandled 500 uses `internal_error` (not a scored spec code). Dockerfile uses `npm ci` with the lockfile.
- **Why:** Same failure message and cost path either way; never leak stacks or misuse `validation_error` for server bugs.
- **Cite:** `src/routes/auth.ts`, `src/app.ts`, `Dockerfile`.

## Orgs

### D9a (orgs). Authz before validation on member mutate

- **Spec left open:** Precedence when authz and validation both fail.
- **Chosen:** PATCH/DELETE members: auth → requireOwner → validate. Precedence 401 → 404 → 403 → 400 → 409 holds.
- **Why:** Spec status precedence; avoid leaking validation detail to outsiders/staff.
- **Cite:** `src/routes/orgs.ts`, `test/orgs.test.ts`.

### D16. Last-owner demotion under lock

- **Spec left open:** How concurrent last-owner demotions are serialized.
- **Chosen:** Lock memberships for the org with `SELECT … FOR UPDATE` inside a transaction before demote/remove checks.
- **Why:** Spec requires 409 `last_owner` even when two owners demote each other at once.
- **Cite:** `src/routes/orgs.ts`.

## Teams (Addendum A)

### D13. Addendum A open readings

- **Spec left open:** Root depth numbering; depth after reparent; staff with zero teams; webhook ownership column; org-remove cascade.
- **Chosen:** Root depth = 1, max = 5. Depth after reparent is max depth of the moved subtree. Staff in zero teams see all org events; staff in ≥1 team see null-team events plus subtree events only. `webhooks.owner_user_id` NULL = org-wide owner webhook; non-null = lead-owned. Removing org membership deletes that user’s `team_members` rows for the org.
- **Why:** Single consistent access module; leads never widen access upward.
- **Cite:** `src/orgs/teams-access.ts`, `src/routes/teams.ts`, `src/migrate.ts`, `docs/ADDENDUM-A.md`.

## Events

### D10. Luxon for event local times

- **Spec left open:** Library and exact DST gap / fall-back algorithm.
- **Chosen:** Luxon. Resolve local→UTC by testing zone offsets for that calendar day; zero matches = gap (`invalid_local_time`); multiple matches = earliest UTC.
- **Why:** Spec requires IANA zones, gap → error, fall-back → earlier occurrence.
- **Cite:** `src/time/local.ts`, `src/routes/events.ts`.

### D12. Strict JSON integers and unknown fields

- **Spec left open:** Whether string `"5"` or floats may coerce into cents/quantities; extra JSON keys.
- **Chosen:** `requireInt` accepts only `typeof number && Number.isInteger`. `rejectUnknownFields` rejects unexpected keys on write bodies (auth, orgs, events, ticket types, orders pay, etc.).
- **Why:** R46 / money-in-cents resilience; avoid silent coercion.
- **Cite:** `src/validate.ts`, `test/validation.test.ts`.

### D9. Single migration for remaining domain tables

- **Spec left open:** Migration strategy across slices.
- **Chosen:** One idempotent `migrate()` SQL block creates events through webhook outbox tables (and later teams columns) with FKs/uniques/indexes up front.
- **Why:** Avoid mid-slice schema thrash; R44 indexes available early.
- **Cite:** `src/migrate.ts`.

### D17. Event cancel side-effects so far

- **Spec left open:** Cancel must void tickets, refund paid, clear waitlist, fire webhooks; later slices may not exist yet.
- **Chosen:** Cancel voids non-void tickets, cancels pending orders, clears waitlist entries for the event’s types. Paid refunds and webhook emit wait for later slices.
- **Why:** Ship cancel without inventing refund/webhook APIs early.
- **Cite:** `src/routes/events.ts`.

## Orders

### D18. Inventory lock + remaining formula

- **Spec left open:** Exact locking strategy under concurrent buyers.
- **Chosen:** Order create locks ticket types `FOR UPDATE` (ordered by id), computes `remaining = quantity − sold − held` (`src/events/remaining.ts`), rejects with `sold_out` when insufficient.
- **Why:** Oversell is the highest-cost bug; row locks serialize stock changes.
- **Cite:** `src/routes/orders.ts`, `src/events/remaining.ts`.

### D19. Idempotency storage and advisory lock

- **Spec left open:** How to store and race-protect idempotency keys.
- **Chosen:** Postgres `idempotency_keys` with request hash + stored response. Concurrent same user/key takes `pg_advisory_xact_lock` derived from user id + key.
- **Why:** Spec requires replay and `idempotency_conflict`; advisory lock collapses parallel first creates.
- **Cite:** `src/routes/orders.ts`, `src/migrate.ts`.

### D20. Free orders and hold seconds

- **Spec left open:** Behavior when `total_cents` is 0; exact use of `ORDER_HOLD_SECONDS`.
- **Chosen:** Zero-total orders are inserted as `paid` with `expires_at` null and tickets issued immediately. Paid holds use `ORDER_HOLD_SECONDS` (default 600) for `expires_at`.
- **Why:** Spec: free tickets skip the hold; env table names the hold duration.
- **Cite:** `src/routes/orders.ts`, `src/config.ts`.

### D21. Expiry sweeper interval

- **Spec left open:** When pending orders expire in the background.
- **Chosen:** In-process sweeper every 2s (`startExpirySweeper`); also lazy-expire on pay/cancel paths. On expire, promote waitlist units if any.
- **Why:** No extra container; keeps holds timely under the harness “one app process” rule.
- **Cite:** `src/orders/expire.ts`, `src/server.ts`.

### D22. Mock card numbers

- **Spec left open:** Exact test card strings (spec lists them; wiring is application detail).
- **Chosen:** `4242424242424242` succeeds; `4000000000000002` → 402 `payment_declined` (order stays pending); anything else → 400 `invalid_card`.
- **Why:** Match the scored payment table.
- **Cite:** `src/routes/orders.ts`.

## Refunds

_(No refund routes yet. Ledger payment rows are written on successful pay; refund entries and routes are deferred.)_

## Waitlist

### D23. Promote helper without join route

- **Spec left open:** Promotion timing relative to release paths.
- **Chosen:** `promoteWaitlistUnits` runs inside transactions that already hold `FOR UPDATE` on the ticket type (cancel/expire release). Uses `FOR UPDATE SKIP LOCKED` on waitlist rows. No public join/list waitlist routes in this tree yet.
- **Why:** Wire release→promote early so later waitlist join can reuse it.
- **Cite:** `src/orders/promote.ts`, `src/orders/expire.ts`, `src/routes/orders.ts`.

## Check-in

_(Not implemented yet.)_

## CSV

### D3 / D9a (CSV). Size gate before full import

- **Spec left open:** Exact oversize handling relative to auth.
- **Chosen:** Fastify multipart plugin ceiling above route caps. Cover/CSV handlers authenticate and check membership, then enforce 5 242 880 / 1 048 576 while reading. Oversize → 413 `payload_too_large`. Import route currently 404s after the size gate (stub).
- **Why:** Spec size caps + auth-before-body; avoid claiming CSV import before the slice exists.
- **Cite:** `src/app.ts`, `src/routes/uploads.ts`, `src/config.ts`.

## Covers

### D3 / D9a (covers). Same size-gate stub; storage shape

- **Spec left open:** Storage medium (harness: Postgres only).
- **Chosen:** Schema columns `events.cover_bytes` / `cover_content_type`. Upload route is auth + size gate then 404 until the cover slice lands. JSON body limit remains 1 048 576.
- **Why:** Durable covers without object storage; don’t ship incomplete magic-byte handling as done.
- **Cite:** `src/migrate.ts`, `src/routes/uploads.ts`.

## Webhooks

### D24. Schema and env now; worker later

- **Spec left open:** Process model for delivery.
- **Chosen:** Tables `webhooks` / `webhook_deliveries` and env `WEBHOOK_RETRY_BASE_SECONDS` / `WEBHOOK_ALLOWED_HOSTS` exist. No CRUD routes and no outbox worker in `src/server.ts` yet.
- **Why:** Migration and config ready for the webhook slice without inventing delivery behavior early.
- **Cite:** `src/migrate.ts`, `src/config.ts`, `src/server.ts`.

## Pagination

### D25. Cursor encoding and defaults

- **Spec left open:** Cursor format (must be server-issued).
- **Chosen:** Default `limit` 50, clamp to max 100, reject `limit` &lt; 1. Cursor `v1:` + base64url JSON of `{createdAt, id}`; unknown/malformed → 400. Lists oldest-first.
- **Why:** Matches the pagination contract without exposing offsets.
- **Cite:** `src/pagination.ts`.
