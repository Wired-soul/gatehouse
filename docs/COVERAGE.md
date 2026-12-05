# Spec coverage

One row per rule in `docs/SPEC.md` (and later `docs/ADDENDUM-A.md`). Status: `done` | `partial` | `gap`. A slice is not done while any of its rows lacks a passing test.

| Spec line / rule | R | Test name | Status |
| --- | --- | --- | --- |
| `GET /api/health` → 200 `{"status":"ok"}` | R1 | `GET /api/health returns 200 {status:ok}` | done |
| Ready within 60s of compose up | R1 | check-compose / compose contract | done |
| Listen `localhost:8080`, routes under `/api` | R2 | `health lives under /api, not bare /health` | done |
| Error envelope `{"error":{"code","message"}}` | R3 | `unknown route returns 404 not_found in spec shape` | done |
| Status 400 invalid input | R3 | multiple validation tests | done |
| Status 401 missing/invalid/expired token | R7 | `invalid bearer returns 401 unauthenticated` | done |
| Status 402 payment failed | R28 | payment_declined card | done |
| Status 403 authenticated but forbidden | R17 | org member role tests | done |
| Status 404 missing or not allowed to see | R4 | org outsider 404 tests | done |
| Status 409 state conflict | R10/R14/R18 | email_taken / slug_taken / last_owner | done |
| Status 413 too large | R3 | body-limits tests | done |
| Status 429 rate limited | R12 | login rate limit tests | done |
| Cross-tenant always 404 never 403 | R4 | get org / members outsider 404 | done |
| Precedence 401 → 404 → 403 → 400 → 409 | R5 | `org route without token returns 401`; PATCH staff 403 before validation | done |
| Error code `validation_error` | R3 | short password / bad slug / etc. | done |
| Error code `invalid_local_time` | R20 | DST gap test | done |
| Error code `invalid_card` | R28 | cards decline/invalid/double pay | done |
| Error code `max_per_order_exceeded` | R26 | sold_out and max_per_order_exceeded | done |
| Error code `unsupported_media_type` | R39 | — | gap |
| Error code `unauthenticated` | R11 | login / bearer tests | done |
| Error code `payment_declined` | R28 | cards decline stays pending | done |
| Error code `forbidden` | R17 | staff add-member 403 | done |
| Error code `not_found` | R4 | outsider / unknown routes | done |
| Error code `email_taken` | R10 | duplicate email test | done |
| Error code `slug_taken` | R14 | duplicate slug test | done |
| Error code `already_member` | R17 | already member test | done |
| Error code `last_owner` | R18 | last_owner + concurrent demote | done |
| Error code `no_ticket_types` | R22 | publish without types | done |
| Error code `event_cancelled` | R21–R23 | patch/publish/cancel cancelled | done |
| Error code `quantity_below_sold` | R24 | quantity_below_sold test | done |
| Error code `sold_out` | R26 | sold_out and parallel oversell | done |
| Error code `sales_closed` | R26 | replay after start; fresh key sales_closed | done |
| Idempotency replay before sales_closed | R27 | replay after event starts returns original | done |
| Error code `idempotency_conflict` | R27 | idempotency replay/conflict | done |
| Error code `invalid_order_state` | R28 | double pay; pay after expiry | done |
| Error code `already_refunded` | R32 | staff forbidden; already_refunded; ticket_checked_in | done |
| Error code `ticket_checked_in` | R32 | staff forbidden; already_refunded; ticket_checked_in | done |
| Error code `not_sold_out` | R34 | join/leave/me; not_sold_out | done |
| Error code `already_on_waitlist` | R34 | join/leave/me; already_on_waitlist | done |
| Error code `already_checked_in` | R35 | — | gap |
| Error code `ticket_void` | R35 | — | gap |
| Error code `payload_too_large` | R3 | JSON/cover/CSV oversize | done |
| Error code `rate_limited` | R12 | 10 wrong then correct → 429 | done |
| Pagination default 50 max 100 clamp | R6 | pagination helper tests | done |
| Pagination bad limit/cursor → 400 | R6 | rejects limit under 1 / non-integer / forged cursor | done |
| Pagination strict integer limit (no 1.5 / 1abc) | R6 | rejects non-integer limit strings and floats | done |
| Pagination HMAC-signed cursors | R6 | rejects forged unsigned cursor payload | done |
| Pagination oldest first + next_cursor | R6 | cursor pagination no repeats (3×limit=1) | done |
| Money integer cents | R7/R24 | ticket type create with ints | done |
| Timestamps UTC ISO with Z | R7/R20 | event response starts_at/ends_at | done |
| Opaque unguessable IDs | R7 | `generates unguessable opaque string IDs` | done |
| Auth `Authorization: Bearer` | R7 | authHeader usage across suite | done |
| Env `ORDER_HOLD_SECONDS` default 600 | R8 | `loads ORDER_HOLD_SECONDS default 600` | done |
| Env `WEBHOOK_RETRY_BASE_SECONDS` default 2 | R8 | `parses overrides and WEBHOOK_ALLOWED_HOSTS` | done |
| Env `WEBHOOK_ALLOWED_HOSTS` default empty | R8 | config parse test | done |
| Persist across restart; `down -v` resets | R9 | named volume compose test | done |
| `POST /api/auth/register` | R10 | register 201 + hash stored | done |
| Password 10–1024 chars | R10 | short password 400 | done |
| Duplicate email case-insensitive 409 | R10 | duplicate email case-insensitive | done |
| Email normalize lowercase only (no trim) | R10 | email with surrounding whitespace is 400 | done |
| User never includes password/token fields | R10 | register response shape | done |
| `POST /api/auth/login` | R11 | login success | done |
| Login failure same message either way | R11 | identical failure messages | done |
| >10 failed logins / 60s → 429 | R12 | 10 wrong then correct 429; window expiry; parallel atomic | done |
| Tokens expire 24h | R13 | me/logout (expiry length assumed; logout covered) | partial |
| `POST /api/auth/logout` → 204 then 401 | R13 | me and logout | done |
| `GET /api/me` → 200 {user} | R13 | me and logout | done |
| `POST /api/orgs` creator owner | R14 | create/list orgs | done |
| Slug rules + `slug_taken` | R14 | invalid and duplicate slug | done |
| `GET /api/orgs` with role | R14 | create/list orgs | done |
| `GET /api/orgs/{orgId}` member/outsider | R15 | get org member/outsider/unauth | done |
| `GET .../members` | R16 | members list/add | done |
| `POST .../members` owner; unknown email 404 | R17 | members list/add | done |
| `PATCH`/`DELETE` members; last_owner | R18 | patch/delete + concurrent demote | done |
| `POST .../events` draft | R19 | create/list/get draft | done |
| Staff can create events | R19 | create/list/get draft | done |
| Non-member event routes 404 | R19 | outsider 404 | done |
| IANA timezone; unknown → validation_error | R20 | DST / unknown zone | done |
| Local times no offset; local+UTC in response | R20 | DST / local times | done |
| DST gap → `invalid_local_time` | R20 | DST gap | done |
| Fall-back → earlier occurrence | R20 | fall-back earlier | done |
| ends_at after starts_at else 400 | R20 | ends after starts | done |
| PATCH only sent fields; cancelled → event_cancelled | R21 | patch, publish, cancel | done |
| Publish needs ticket type; republish no-op | R22 | patch, publish, cancel | done |
| Cancel owner only; staff 403 | R23 | patch, publish, cancel | done |
| Cancel voids/clears waitlist + refund ledger | R23 | cancel refunds paid tickets into ledger | done |
| Ticket type bounds + default max_per_order 10 | R24 | remaining and quantity_below_sold | done |
| `remaining` = qty − sold − held | R24 | remaining and quantity_below_sold | done |
| quantity below sold+held → 409 | R24 | quantity_below_sold | done |
| Public `GET /api/events` published only | R25 | public list/detail published only | done |
| `?org={slug}` filter; unknown → empty | R25 | public list/detail | done |
| Public detail draft/cancelled 404 | R25 | public list/detail | done |
| Strict JSON integers (no string `"5"`, no floats for cents) | R24/R46 | `rejects string and float price_cents / quantity` | done |
| Unexpected fields → 4xx | R46 | `rejects unknown fields on register`; ticket-type unknown | done |
| Orders create/hold/pay/expire/idempotency | R26–R31 | orders suite | done |
| Env ORDER_HOLD_SECONDS used for expires_at | R8/R26 | hold then pay expires_at present | done |
| 50 parallel last-10 tickets exactly 10 sold | R26 | parallel buyers test | done |
| R26 draft/cancelled 404 before idempotency | R26 | draft event 404 before key consumed | done |
| R27 concurrent same key = one order | R27 | 10 concurrent same key | done |
| R28 pay/cancel authz 403 staff 404 outsider | R28 | staff/owner 403 outsider 404 | done |
| R29 cancel releases; pay after expiry 409 | R29 | cancel releases; expiry marks expired | done |
| Webhook URL private/loopback/metadata block | R42 | webhook URL rules + register reject | done |
| Webhook URL multicast/reserved/docs + fe80::/10 | R42 | rejects multicast, reserved, docs, link-local | done |
| Refunds + ledger | R32–R33 | partial/full; concurrent buy/refund summary | done |
| Refund idempotency replay before order state | R32 | same key after full refund returns 201 | done |
| Lead refunds/ledger scoped | R56 | lead refunds led; 403 unled; 404 hidden; concurrent key | done |
| Waitlist promote | R34 | promote on refund; event cancel clears | done |
| Waitlist sales window / event started → sales_closed | R34 | join before window or after start | done |
| Waitlist leave + /me not sales-window gated | R34 | leave/me after join while sales_closed | done |
| Check-in + attendees | R35–R36 | — | gap |
| CSV import/export | R37–R38 | — | gap |
| Cover images magic bytes + Postgres storage | R39 | body-limit auth path only | partial |
| Webhooks HMAC / retries / SSRF | R40–R43 | CRUD + signed order.paid delivery | done |
| Load p95 < 500ms R44 routes | R44 | schema indexes present; load-check later | partial |
| No secret leakage | R45 | secret-scan script | partial |
| Safe HTTP headers (nosniff, no-referrer, DENY; no-store with Auth) | R45 | security-headers tests | done |
| Malformed input never 500 | R46 | malformed JSON test | partial |
| Two containers only; durable side state in Postgres | R47 | compose contract + schema | done |
| Stack TypeScript + Fastify + Postgres | R48 | Dockerfile / compose | done |
| JSON body limit 1 MB → 413 | R3 | JSON body over 1 MB | done |
| Cover >5_242_880 → 413 after auth | R39 | cover multipart oversize | done |
| CSV >1_048_576 → 413 after auth | R37 | CSV multipart oversize | done |
| Cover without auth → 401 before body | R39 | cover without auth returns 401 | done |
| Dockerfile `npm ci` + lockfile | D9a | compose build / package-lock present | done |
| Login always argon2.verify (dummy hash) | D9a | login identical messages | done |

## Addendum A

| Spec line / rule | R | Test name | Status |
| --- | --- | --- | --- |
| teams + team_members tables; events.team_id; webhooks.owner_user_id | R49 | schema migration teams columns | done |
| GET teams / team members paginated | R50 | teams list/members in R53/R54 flows | done |
| Create root (owner) / child (lead subtree); depth ≤5 | R51 | depth + staff/lead create tests | done |
| PATCH/DELETE owner; cycle; deepest-after-move; team_not_empty | R52 | depth, cycle, not_empty | done |
| Memberships: org member, first/last owner-only, subtree lead, already_member | R53 | first/last owner-only; already_member; org remove clears | done |
| visibleEvents / leadsEvent recursive CTE; Music isolation; 404 vs 403 | R54 | Music cannot see Toronto or Sports | done |
| Event team_id same org; create/move rules | R55 | lead move between led teams; uncovered create 403; lead null 403 | done |
| Lead refunds/ledger scoped (webhooks later) | R56 | lead refunds/ledger test | done |
| First team / last team owner-only | R53 | first/last owner-only test | done |
| Error codes team_too_deep, team_cycle, team_not_empty | R57 | depth/cycle/not_empty tests | done |
| POST/GET/PATCH/DELETE team endpoints table | R50–R53 | teams route tests | done |
| Cover / order / attendee lists filtered by visibility | R54 | — | gap |
