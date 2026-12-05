# Architecture

## Overview

Gatehouse is a multi-tenant event ticketing API. Organizations create events and ticket types; attendees buy tickets; staff check in at the door. The hidden suite talks to HTTP JSON (and multipart/CSV/images) on port 8080 under `/api`.

## Components

| Piece | Responsibility |
| --- | --- |
| app | Fastify (TypeScript) process: HTTP API, authn/authz, inventory transactions, in-process expiry and webhook outbox workers |
| db | Postgres 16: users/sessions/orgs, events (covers as `bytea`), ticket types, orders/items/tickets, waitlist, ledger, idempotency keys, login rate-limit rows, webhooks + delivery outbox |

## Data flow

```mermaid
flowchart LR
  Client[Client] --> App[Fastify app :8080]
  App --> Db[(Postgres)]
  App -->|async POST signed webhooks| Hook[Subscriber URLs]
```

Request path: JSON/multipart → validate → authn → tenant/authz (cross-org → 404) → transaction when mutating shared inventory → response. Webhook delivery is asynchronous via a Postgres outbox (same app process).

## Key decisions

See `docs/DECISIONS.md` (D1–D5).

## Failure modes

- App/db: compose `restart: unless-stopped` so a crash recovers without a host `.env`.
- Database unavailable at boot: server waits on `depends_on` + `waitForDb` before listen; health is not served until then.
- Bad input: boundary validation → 4xx with `{"error":{"code","message"}}`. Oversize → 413 `payload_too_large`.
- Unhandled errors: logged without bodies/tokens; stable JSON error body (no stack traces to clients).

## Scaling notes

One app process and one Postgres volume for the event. Bounds: JSON 1 MB; CSV upload 1,048,576 bytes; cover 5,242,880 bytes; list `limit` max 100. Under load, inventory locks and webhook delivery are the first pressure points; no extra containers to scale out.
