# Agent rules

This file is the source of truth. `CLAUDE.md` and `.cursor/rules/harness.mdc` point here.

The app is written during the event, after the spec is revealed. A hidden test suite scores behavior. Security, correctness under load, architecture, and documentation are scored too. Documentation carries extra weight.

## Rules

- **docker compose up only.** The only supported run path is `docker compose up --build` from a clean clone after `cp .env.example .env`. Add no second start script.
- **No secrets.** Secrets live in `.env`, which stays untracked. Images, git, logs, and chat logs stay free of secrets and personal info. Run `./scripts/secret-scan.sh` before every commit.
- **Follow the spec literally.** Names, routes, fields, status codes, and error text match the spec. Build no feature the spec does not ask for.
- **Validate input.** Check type, length, and allowed values at the boundary. Treat every request as untrusted, including ids in the path.
- **Parameterized queries.** Use placeholders or the language's equivalent. Build no query by concatenating input.
- **Transactions for races.** A read-modify-write or multi-row change that can race runs in a transaction, or as one atomic statement. Add a concurrency test when state is shared.
- **Tests for every endpoint.** Each route has tests for the success case, invalid input, and authz when the spec has auth. Name the requirement id in the test.
- **Keep docs current.** Update `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/TESTING.md`, and the README in the same change as the behavior they describe.

## Definition of done

A slice is done when all of these are true:

1. `docs/SPEC.md` holds the spec verbatim, and `docs/REQUIREMENTS.md` lists the behavior with a stable id (`R1`, `R2`, …).
2. The new or changed requirement has a test that failed before the code and passes after it.
3. Every endpoint so far has the tests above.
4. Input is validated, queries are parameterized, and races are handled with transactions.
5. `docker compose up --build` works. `HEALTH_URL=http://127.0.0.1:8080/health ./scripts/check-compose.sh` exits 0. Change the URL if the spec uses another port.
6. `./scripts/secret-scan.sh` exits 0.
7. Architecture, decisions, and testing notes match the code.
8. The commit contains that slice only, and the message names the requirement id.

## Before any application code

1. Read the whole spec. Then read it again.
2. Write `docs/SPEC.md` with the spec verbatim, and copy that same text to `SPEC.md` at the repo root. The day kit looks for the root file.
3. Write `docs/REQUIREMENTS.md`. One behavior per id, with the spec source, the behavior, and the test. Kind is `explicit` or `assumption`. Do not renumber ids. Write a short `PLAN.md`: data model, routes, build order, and the tests. Keep it small enough to finish today.
4. Fill in `docs/ARCHITECTURE.md`.
5. Log the stack choice and every assumption in `docs/DECISIONS.md`.

A blocking question is one where two honest readings would fail a hidden test. Ask only those, then stop. Otherwise take the simpler reading, record it as an assumption, and continue.

Copy `templates/docker-compose.example.yml` and `templates/Dockerfile.example` into place when you scaffold. `node/` and `python/` are day-kit starters (Dockerfile plus compose, app and Postgres). Copy one pair to the repo root when that language matches the spec. Where they disagree with the templates, keep the harness defaults: non-root user, healthcheck, and secrets only in `.env`. Drop Postgres only when the spec needs no database, and record that decision. If the spec names a health route, use it. If it names none, add `GET /health` that returns 200 and does no other work, and record that assumption.

Leave the top-level `README.md` as the day-of runbook until the hardening pass. Then rewrite it so a judge can run and understand the app. Quick start remains `docker compose up --build`. Keep the harness files.

## Test first

For each requirement: failing test, confirm the failure, smallest code that passes, full suite, docs, then the checks in the definition of done. Commit that slice alone.

Choose the language only after the requirements exist. One language, one app process, ordinary libraries. Tests run without a paid account.

## Security and load

- Enforce the authn and authz the spec describes. Add no account system the spec omits.
- Errors are a stable body and a status code. Responses contain no stack traces, file paths, or query text.
- Rate-limit public write routes with a simple in-process limiter when the spec exposes them. Record the numbers.
- Set the usual safe HTTP headers. Log method, path, and status. Leave out bodies, tokens, passwords, and personal data.
- The container runs as a non-root user. Keep the template defaults unless a decision entry explains the change.
- Pin dependency versions.
- Bound body size, list size, and in-memory queues. Set timeouts on outbound calls. Keep `/health` free of slow work.
- During hardening, run `./scripts/load-check.sh` against `/health` and the busiest route. Wrong results and server errors are bugs.

## Mid-event twist

Stop feature work. Then, in order:

1. Re-read the full spec, including the twist. `TWIST-PLAYBOOK.md` is the one-page version of this list.
2. Append the twist to `docs/SPEC.md` and to root `SPEC.md` under a heading `Spec Changes`, with the time it arrived. Keep the original text.
3. Diff `docs/REQUIREMENTS.md`. Add ids, edit changed ids in place, mark dropped ids removed. Do not renumber.
4. Update tests first. Confirm the new and changed tests fail.
5. Then change application code until the suite passes.
6. Update architecture, decisions, security notes, and testing notes.
7. Run `./scripts/check-compose.sh` and `./scripts/secret-scan.sh`. Commit.

## Chat logs

Export coding-session transcripts into `chat-logs/` before submission. See `chat-logs/README.md`. Scan them before committing.

## Services

- Only two containers in docker-compose.yml: app and db (Postgres). No Redis, queues, or object storage. Rate limits, idempotency keys, the webhook outbox, and cover images live in Postgres.
