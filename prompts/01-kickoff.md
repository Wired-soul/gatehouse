# Kickoff

Paste this whole file into the coding agent. Paste the spec where indicated. Follow `AGENTS.md`.

---

You are building the hackathon app in this repo. `AGENTS.md` is the source of truth. The only run path is `docker compose up --build`. Follow the spec literally. Build nothing it does not ask for.

The spec follows.

```
SPEC:
<paste the full spec here>
```

Do these steps in order.

1. Read the spec twice. Write it verbatim to `docs/SPEC.md`.
2. Write `docs/REQUIREMENTS.md`. Number `R1`, `R2`, `R3`, and so on. Each item has the spec source, one testable behavior, and the test that will prove it. Mark each `explicit` or `assumption`. Do not renumber ids later.
3. Ask only blocking questions: cases where two honest readings would fail a hidden test. Then stop and wait. If nothing blocks, choose the simpler reading, record it in `docs/DECISIONS.md`, and continue.
4. Choose the simplest boring stack you can test and ship today. One language, one app process. Record the choice and what you set aside in `docs/DECISIONS.md`.
5. Fill `docs/ARCHITECTURE.md`: components, data flow, a mermaid diagram, failure modes, scaling notes.
6. Scaffold, and stop before feature code. Copy `templates/docker-compose.example.yml` to `docker-compose.yml` and `templates/Dockerfile.example` to `Dockerfile`. Adapt them. Keep the app and Postgres services, both healthchecks, and `depends_on`. Drop Postgres only when the spec needs no database, and log that decision. Copy `.env.example` to `.env`. Add `.dockerignore` so `.env` and `.git` stay out of the image. `GET /health` returns 200 unless the spec names another health route. `docker compose up --build` must serve that route. Commit the scaffold.
7. Build one requirement at a time. Write the failing test first, watch it fail, implement, run the full suite. Every endpoint gets tests for success, invalid input, and authz when the spec has auth. Validate input. Use parameterized queries. Wrap races in a transaction. Update docs in the same commit. Run:

```bash
HEALTH_URL=http://127.0.0.1:8080/health ./scripts/check-compose.sh
./scripts/secret-scan.sh
```

Change the URL if the spec uses another port. Commit the slice. The message names the requirement id.

Stop when every requirement has a passing test and the definition of done in `AGENTS.md` holds.
