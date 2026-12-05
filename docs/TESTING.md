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
npm test
```

Uses Node's built-in test runner with `tsx` (`test/**/*.test.ts`). Prefer `app.inject` so tests do not need a live port.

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

`check-compose.sh` tears the stack down when it finishes.
