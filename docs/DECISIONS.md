# Decisions

Log a choice when you pick a behavior the spec leaves open, choose a stack, or relax a template default. Keep entries short.

## Format

### D1. Title

- Status: accepted
- Context: what forced the choice
- Decision: what we did
- Consequences: what got easier, and what got harder

## Log

### D1. Stack: TypeScript, Fastify, Postgres

- Status: accepted
- Context: Kickoff chose one language and one app process; user directed TypeScript + Fastify + Postgres; harness allows only app + db containers.
- Decision: Node 22, Fastify 5, `pg`, in-process expiry/webhook workers later. No Redis, queues, or object storage.
- Consequences: Ordinary libraries and `node --test`. Covers, idempotency, rate limits, and webhook outbox live in Postgres.

### D2. Health route and compose healthcheck

- Status: accepted
- Context: Spec names `GET /api/health` → `200 {"status":"ok"}`. Harness template used `/health`.
- Decision: Implement `/api/health`. Compose healthcheck and `HEALTH_URL` use `http://127.0.0.1:8080/api/health`. Server listens only after Postgres accepts connections.
- Consequences: `check-compose.sh` must pass `HEALTH_URL=.../api/health`.

### D3. Body limits

- Status: accepted
- Context: Spec caps CSV at 1,048,576 bytes and covers at 5,242,880 bytes; JSON oversize must be a clean 4xx. User required 1 MB JSON and our error envelope for all oversize.
- Decision: Fastify `bodyLimit` 1,048,576. Multipart plugin max 5,242,880; cover/CSV handlers enforce their caps while reading. Oversize → 413 `payload_too_large` via the shared error handler (never raw framework text).
- Consequences: Scaffold registers cover/import routes that enforce size then require auth (401 until the auth slice).

### D4. Opaque bearer sessions (preview)

- Status: accepted
- Context: Spec needs logout and 24h expiry; JWTs alone do not revoke.
- Decision: Random opaque bearer tokens stored hashed server-side (implemented in the auth slice). Scaffold rejects all bearers with 401.
- Consequences: Org routes return 401 until register/login exist.

### D5. secret-scan skips verbatim SPEC files

- Status: accepted
- Context: Spec contains a public organizer email; `secret-scan.sh` failed on `SPEC.md` / `docs/SPEC.md`.
- Decision: Skip those two paths in the scanner. Spec text stays verbatim.
- Consequences: Real secrets in other files still fail the scan.

### D6. Compose works with no `.env`

- Status: accepted (superseded in part by D17)
- Context: Judges run `docker compose up` from a fresh clone with no `.env`. The template required `POSTGRES_PASSWORD` and a present `env_file`, which failed that path.
- Decision: Default `POSTGRES_PASSWORD` to `change-me` in both the db service and the app `DATABASE_URL`. Keep `curl` in the runtime image for the `/api/health` healthcheck. (D17 later drops `env_file` entirely.)
- Consequences: A clean clone starts with zero setup. Local `.env` can still override. Default password is a known placeholder, fine for the event scoring environment.

### D7. Postgres port only in test compose override

- Status: accepted
- Context: Judges must see only host port 8080. Publishing `5432` on the main compose file would expose the database.
- Decision: `docker-compose.yml` does not publish db ports. `docker-compose.test.yml` adds `5432:5432` for local `npm test` against the db. Use `docker compose -f docker-compose.yml -f docker-compose.test.yml up -d db` (also `npm run test:db`).
- Consequences: Fresh-clone judge path stays app-only on 8080. Developers need the override (or another Postgres) for host-side tests.

### D8. Auth sessions and password hashing

- Status: accepted
- Context: Spec requires slow salted hashes, logout, and 24h expiry.
- Decision: argon2id for passwords. Opaque bearer tokens stored as SHA-256 hashes in `sessions` with `expires_at`. Login failures live in Postgres (`login_failures`) for the 10-per-60s limit.
- Consequences: Native `argon2` build in the image; tests run with `--test-concurrency=1` so migrations and truncates stay orderly.

### D9a. Authz/error hardening

- Status: accepted
- Context: PATCH validated body before owner checks; uploads read files before auth; 500s reused `validation_error`; login skipped verify for unknown emails.
- Decision: PATCH/DELETE members do auth → requireOwner → validate. Cover/CSV auth+membership then read (plugin fileSize ceiling above route caps). Malformed JSON → 400. Unhandled 500 uses `internal_error` (not a scored spec code). Login always `argon2.verify` against a dummy hash when the user is missing. Dockerfile uses `npm ci` with `package-lock.json`.
- Consequences: Body-limit tests use a real member token. Precedence 401→404→403→400→409 holds on member PATCH.

### D11. Login rate limit: "more than 10" means block at 10 stored failures

- Status: accepted
- Context: Spec: "More than 10 failed logins for one email within 60 seconds returns 429". Two readings: block after 11 recorded failures, or block once 10 are stored (11th attempt).
- Decision: Lowercased email key in `login_rate_limits`. After **10** in-window failures, further attempts (including the correct password) return 429 `rate_limited` and do not reset the counter. Failures are counted with a single `INSERT … ON CONFLICT DO UPDATE … RETURNING` so concurrent bad logins serialize on the row and cannot all slip under the cap.
- Consequences: Test is 10 wrong → correct gets 429; expire `window_started_at` to unblock.

### D12. Strict JSON integers and unknown fields

- Status: accepted
- Context: Spec R46 / money-in-cents require resilient malformed input; string `"5"` and floats must not coerce into integer cents.
- Decision: `requireInt` accepts only `typeof number && Number.isInteger`. `rejectUnknownFields` rejects unexpected keys on write bodies (auth, orgs, events, ticket types). Allowed lists may include future `team_id` before teams land.
- Consequences: Clients must send JSON numbers for cents/quantities; extra fields are 400 `validation_error`.

### D10. Luxon for event local times

- Status: accepted
- Context: Spec requires IANA zones, DST gap → `invalid_local_time`, fall-back → earlier occurrence.
- Decision: Use Luxon. Resolve local→UTC by testing zone offsets for that calendar day; zero matches = gap; multiple matches = pick earliest UTC.
- Consequences: Cancel voids tickets / cancels pending orders / clears waitlist in-slice; paid refunds and webhooks wait for later slices.

### D9. Single migration for remaining domain tables

- Status: accepted
- Context: After auth/orgs, later slices need events through webhooks without mid-slice schema thrash. R44 load paths need indexes early.
- Decision: One idempotent `migrate()` SQL block also creates `events` (with `cover_bytes` / `cover_content_type`), `ticket_types`, `orders`, `order_items`, `tickets`, `waitlist_entries`, `ledger_entries`, `idempotency_keys`, `webhooks`, and `webhook_deliveries` (outbox), with FKs/uniques and indexes aimed at public event list/detail, order detail, org orders, attendees, ledger, and outbox polling.
- Consequences: Boot always applies the full schema. Feature slices add application code against tables that already exist.

### D18. Reviewer hardening after waitlist

- Status: accepted
- Context: Post-waitlist review: refund replay after full refund; loose limit parsing; incomplete SSRF ranges; email trim; unsigned cursors.
- Decision: (1) Refunds look up/replay idempotency keys before the order-state check, mirroring orders. (2) `limit` must be strict decimal digits / integers — `1.5` and `1abc` → 400. (3) Webhook URL blocks add multicast, reserved, benchmarking, and documentation nets; IPv6 link-local is `fe80::/10`. (4) Email normalize lowercases only (no trim). (5) Waitlist join alone enforces the sales window; leave and `/me` do not. (6) Pagination cursors are `v1:` + body + HMAC-SHA256 (secret derived at boot from `DATABASE_URL`).
- Consequences: Replayed refund keys stay 201 after full refund; forged cursors and padded emails fail validation; SSRF denylist matches broader special-use ranges.

### D17. Compose: no env_file; fixed container PORT; restart unless-stopped

- Status: accepted
- Context: Portability / Compose v2: `env_file` is optional elsewhere but judges must get defaults with no `.env`. Host `PORT` must remap without changing the in-container listen port.
- Decision: Drop `env_file` entirely; every var uses `${VAR:-default}`. App `environment.PORT` is fixed `"8080"`; `ports` stays `"${PORT:-8080}:8080"`. Both services `restart: unless-stopped`. `TZ=UTC` on app and db.
- Consequences: `PORT=18080` publishes host 18080 → container 8080; health at `http://127.0.0.1:18080/api/health` proves the split.

### D16. Cursor timestamps keep Postgres microseconds

- Status: accepted
- Context: Keyset pagination used `Date#toISOString()` (ms) while `timestamptz` stores µs, so `(created_at, id) > cursor` re-matched the last row forever.
- Decision: Encode cursors with `to_char(... AT TIME ZONE 'UTC', '...SS.US"Z"')` selected alongside each page row; compare with `::timestamptz`.
- Consequences: limit=1 walks return distinct ids and a null `next_cursor` at the end.

### D15. Security headers via onSend

- Status: accepted
- Context: Spec hardening asks for usual safe HTTP headers without a reverse proxy.
- Decision: Fastify `onSend` sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` on every response; `Cache-Control: no-store` only when the request carried `Authorization`.
- Consequences: Public health stays cacheable by intermediaries; authenticated responses are not stored.

### D14. DATABASE_URL required in process env (no hardcoded fallback)

- Status: accepted
- Context: R45 / reviewer: hardcoded DB URLs in app/helpers hide misconfiguration.
- Decision: `loadConfig` and `createApp` require `DATABASE_URL` from env. Tests set it via `test/setup-env.ts` (or the shell). Compose still supplies defaults in `docker-compose.yml` so `docker compose up` works with no `.env`.
- Consequences: Missing `DATABASE_URL` fails fast locally; judges using compose are unaffected.

### D13. Addendum A open readings

- Status: accepted
- Context: Addendum A nested teams; several details left to judgment.
- Decision: Root depth=1 max=5. Depth after reparent is max depth of moved subtree. Staff in zero teams see all org events; staff in ≥1 team see null-team events plus subtree events only. `webhooks.owner_user_id` NULL = org-wide owner webhook; non-null = lead-owned. Removing org membership deletes that user's `team_members` rows for the org.
- Consequences: Access module is the single source for event visibility; leads never widen access upward.
