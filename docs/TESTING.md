# Testing

Test first. The hidden suite grades the spec, so names, status codes, and error text must match it.

## Workflow

For each requirement id:

1. Write a test that fails because the behavior is missing. Put the id in the test name.
2. Run it and confirm it fails.
3. Write the smallest code that passes.
4. Run the full suite.
5. Update docs if behavior or setup changed.
6. Run `./scripts/check-compose.sh` and `./scripts/secret-scan.sh`.
7. Commit that slice.

## Test command

```bash
npm run test:db   # publishes Postgres 5432 via docker-compose.test.yml
npm test
```

Uses Node's built-in test runner with `tsx` (`test/**/*.test.ts`). Prefer `app.inject` so tests do not need a live app port. The judge compose file does **not** publish 5432; only the test override does.

```bash
# equivalent db start
docker compose -f docker-compose.yml -f docker-compose.test.yml up -d db
```

## What to cover

- Every endpoint: success, invalid input, and authz when the spec has auth.
- Empty collections, missing records, and the boundary values the spec names.
- Duplicate creates and any other conflict the spec describes.
- Shared state under two concurrent requests. The update must be a transaction or one atomic statement.

## Load

`./scripts/load-check.sh` is a status-code count, not a substitute for correctness tests. During hardening, run it against `/health` and the busiest route:

```bash
./scripts/load-check.sh http://127.0.0.1:8080/health 10 50
```

Wrong bodies and `5xx` responses are bugs. Write the counts in the README.

## Harness checks

| Check | Command |
| --- | --- |
| Compose and health | `HEALTH_URL=http://127.0.0.1:8080/api/health ./scripts/check-compose.sh` |
| Status codes under concurrency | `./scripts/load-check.sh URL CONCURRENCY REQUESTS` |
| Keys and tokens | `./scripts/secret-scan.sh` |

## Slice coverage

| Slice | Requirement ids | Notes |
| --- | --- | --- |
| Scaffold | R1–R3, R5–R9 (R4 full authz with orgs deferred) | Health, errors, body limits, pagination helper, env/compose, opaque ids |
| Auth + orgs | R10–R18 (+ R4 on org routes) | Register/login/logout/me, rate limit, orgs/members, tenant 404, last-owner race |
| Events | R19–R25 | Org/public events, Luxon DST, publish/cancel, ticket types + remaining |
| Addendum A schema | R49 | teams, team_members, events.team_id, webhooks.owner_user_id |
| Teams | R50–R55, R57 | CRUD, depth/cycle, memberships, visibleEvents matrix, team_id move |
| Orders | R26–R31 | Hold/pay/free/sold_out/idempotency/50-parallel/cancel/authz/expiry |
| Refunds + ledger | R32–R33, R56 | Partial/full; idempotency before state; lead scope |
| Webhooks | R40–R43 | CRUD, SSRF ranges, signed delivery |
| Waitlist | R34 | Join/leave/me; promote; join-only sales window |
| Reviewer | R6/R10/R32/R42 | Strict limit; signed cursors; email no-trim; refund replay; SSRF ranges |

`check-compose.sh` tears the stack down when it finishes.
