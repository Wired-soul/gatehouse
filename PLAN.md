# Plan

Stack: **TypeScript + Fastify + Postgres**. Two compose services only: `app`, `db`.

Security in every slice: org tenant check (cross-org → **404**, never 403), input validation, parameterized queries. No late security phase.

## Data model (Postgres)

| Table | Notes |
| --- | --- |
| `users` | id, email (citext unique), name, password_hash, created_at |
| `sessions` | token_hash, user_id, expires_at (logout deletes / marks revoked) |
| `organizations` | id, name, slug unique |
| `memberships` | org_id, user_id, role (`owner`\|`staff`), unique (org, user) |
| `events` | org_id, title, description, timezone, starts_at/ends_at UTC + local strings, status, cover_bytes, cover_content_type |
| `ticket_types` | event_id, name, price_cents, quantity, max_per_order, sales_start, sales_end |
| `orders` | user_id, event_id, status, total_cents, expires_at, card_last4, idempotency_key |
| `order_items` | order_id, ticket_type_id, quantity, unit_price_cents |
| `tickets` | order_id nullable (CSV comps), ticket_type_id, holder_email, holder_name, code unique, status, checked_in_at |
| `idempotency_keys` | user_id, key, request_hash, response_status, response_body, created_at |
| `waitlist_entries` | ticket_type_id, user_id, created_at; unique (tt, user) |
| `ledger_entries` | org_id, order_id, type (`payment`\|`refund`), amount_cents, created_at; append-only |
| `webhooks` | org_id, url, events[], secret |
| `webhook_deliveries` / outbox | webhook_id, event_id (stable), type, payload, attempts, next_attempt_at, last_status_code |
| `login_failures` | email, attempted_at (for 429 window) |

Inventory: `remaining` = quantity − (paid/valid tickets + pending-order holds). Holds and mutations in **transactions** with row locks on ticket_types (or equivalent) to prevent oversell.

## Routes (build order)

1. **Scaffold** — Dockerfile, compose (app+db), `.env`, `GET /api/health` (R1, R47, R48).
2. **Auth** — register, login, logout, me (R10–R13); rate limit table (R12).
3. **Orgs / members** — CRUD paths (R14–R18) with tenant 404 on every org route.
4. **Events / ticket types** — org + public routes, TZ rules, publish/cancel skeleton without full cancel side-effects yet (R19–R22, R24–R25); cancel side-effects with refunds/webhooks later.
5. **Orders / pay / cancel / expire** — holds, idempotency, mock cards, concurrency tests (R26–R31, R29 sweeper).
6. **Org order list + me orders/tickets** (R30).
7. **Refunds + ledger** (R32–R33).
8. **Waitlist + promotion on release** (R34); wire into cancel/expire/refund.
9. **Full event cancel** side-effects (R23) + webhooks.
10. **Check-in + attendees** (R35–R36).
11. **CSV import/export** (R37–R38).
12. **Cover upload/serve** in Postgres (R39).
13. **Webhooks** CRUD, outbox worker, SSRF rules, signatures (R40–R43).
14. **Hardening** — load (R44), secret hygiene (R45), fuzz (R46), docs (README, HARNESS.md, DECISIONS).

## Tests per slice

For each endpoint: success, invalid input, authz (401 / member 403 / outsider **404**). Name requirement ids in tests. Add concurrency tests for: oversell, idempotent order create, double pay, last owner, double check-in, waitlist promote, webhook outbox.

## Assumed readings (see REQUIREMENTS)

- Waitlist on non-published/unknown event → 404; published but started → 409 `sales_closed` (mirror orders).
- Purchased ticket `holder_name` defaults to buyer’s name (parallel to email).
- Expiry and webhook dispatch run in-process against Postgres; no extra containers.

## Done when

`docs/SPEC.md` + `docs/REQUIREMENTS.md` current; each built Ri has a passing test that failed first; `docker compose up --build` + `HEALTH_URL=http://127.0.0.1:8080/api/health ./scripts/check-compose.sh`; `./scripts/secret-scan.sh`; docs match code.
