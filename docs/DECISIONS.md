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

- Status: accepted
- Context: Judges run `docker compose up` from a fresh clone with no `.env`. The template required `POSTGRES_PASSWORD` and a present `env_file`, which failed that path.
- Decision: Default `POSTGRES_PASSWORD` to `change-me` in both the db service and the app `DATABASE_URL`. Set `env_file` to `{ path: .env, required: false }`. Keep `curl` in the runtime image for the `/api/health` healthcheck.
- Consequences: A clean clone starts with zero setup. Local `.env` can still override. Default password is a known placeholder, fine for the event scoring environment.
