# Submission

Paste this whole file into the coding agent at 6:15 PM. Check the list. Report each line as PASS or FAIL. Fix only failures that are safe to fix before 7:00 PM. Add no features.

---

Submission check. The event ends at 7:00 PM.

- [ ] `docker compose up --build` is the run path in the README, and it starts the app
- [ ] `HEALTH_URL=http://127.0.0.1:8080/health ./scripts/check-compose.sh` exits 0
- [ ] Every endpoint has tests, and the suite passes
- [ ] `./scripts/load-check.sh` has been run and the counts are in the README
- [ ] `./scripts/secret-scan.sh` exits 0
- [ ] `.env` is untracked. No secrets or personal info in the tree or the chat logs
- [ ] `docs/SPEC.md`, `docs/REQUIREMENTS.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/TESTING.md`, and `docs/SECURITY-CHECKLIST.md` exist and match the app
- [ ] Harness files are still present: `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/harness.mdc`, `prompts/`, `scripts/`, `templates/`
- [ ] `chat-logs/` has the session transcripts, named `NN-tool-topic.md` (see `chat-logs/README.md`)
- [ ] The GitHub repo is public
- [ ] `git status` is clean and the branch is pushed

If a secret was committed, say so and stop for a human. Rotate that credential. Do not rewrite history unless the human asks.

When every line is PASS, stop.
