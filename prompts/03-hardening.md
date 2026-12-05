# Hardening

Paste this whole file into the coding agent at 5:00 PM. Follow `AGENTS.md`. Fix gaps. Add no features.

---

This is the hardening pass. The submission deadline is 6:15 PM. The event ends at 7:00 PM.

1. Re-read `docs/SPEC.md` and `docs/REQUIREMENTS.md`. List any requirement that has no test. Add the missing test first, then the code.
2. Walk `docs/SECURITY-CHECKLIST.md`. Tick a box only after you have looked. Fix failures.
   - Invalid input is rejected.
   - Queries are parameterized.
   - Races use transactions.
   - Error responses have no stack traces, paths, or query text.
   - `.env` is untracked. The image has no secrets. `./scripts/secret-scan.sh` exits 0.
   - The app container runs as non-root. Compose healthchecks pass.
3. Run a load check and write the counts into the README load notes:

```bash
./scripts/load-check.sh http://127.0.0.1:8080/health 10 50
```

Repeat for the busiest route. Fix server errors and wrong results. Record a real limit if you added rate limiting.

4. Rewrite the top-level `README.md` so a judge who was not here can run the app. Quick start is `docker compose up --build`. Include config, how to call the API, tests, architecture summary, security notes, load notes, known limits, and how this harness was used. Point at `docs/ARCHITECTURE.md`.
5. Confirm `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, and `docs/TESTING.md` match the code.
6. Run:

```bash
HEALTH_URL=http://127.0.0.1:8080/health ./scripts/check-compose.sh
./scripts/secret-scan.sh
```

Commit the hardening fixes.
