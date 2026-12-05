# Harness

## Builder setup

- **Grok Build agent** on macOS, working in one main chat (“Project kickoff”) on `main`, building Gatehouse in requirement slices.
- **AI assistant** used for planning, spec review, and addendum readings (not the slice committer).
- **Docs helper** (“Gatehouse docs”) in a separate git worktree (`~/gatehouse-docs` on branch `docs/readme-harness`) that only writes submission docs and never edits the main working tree.

## Harness files

| Path | What it does |
| --- | --- |
| `AGENTS.md` | Source of truth for agent rules: compose-only run path, test-first slices, security, mid-event twist procedure, definition of done. |
| `CLAUDE.md` | Short pointer that tells agents to follow `AGENTS.md`. |
| `PLAN.md` | Day plan: data model, route build order, tests per slice, assumed readings. |
| `.cursor/rules/harness.mdc` | Always-on Cursor rule: follow `AGENTS.md`, write SPEC/REQUIREMENTS before app code, keep compose working. |
| `prompts/01-kickoff.md` | Paste-at-start prompt: write SPEC/REQUIREMENTS, scaffold from templates, then slice build. |
| `prompts/02-twist.md` | Paste when an addendum arrives: stop features, re-read spec, diff requirements, tests then code. |
| `prompts/03-hardening.md` | Late-day hardening pass: fix gaps, no new features. |
| `prompts/04-submission.md` | Pre-deadline checklist for compose, tests, scans, docs, chat-logs, public repo. |
| `templates/Dockerfile.example` | Starting Dockerfile pattern (non-root, health-oriented) copied/adapted into root `Dockerfile`. |
| `templates/docker-compose.example.yml` | Starting compose pattern (app + db) adapted into root `docker-compose.yml`. |
| `scripts/check-compose.sh` | Fresh `docker compose up`, poll health URL, tear down; exits non-zero on failure. |
| `scripts/secret-scan.sh` | Greps the worktree for keys/tokens/emails; run before commits. |
| `scripts/load-check.sh` | Parallel curl status-code counts against a localhost URL under load. |
| `chat-logs/README.md` | How to name and sanitize coding-session transcripts for submission. |
| `chat-logs/01-grok-build-gatehouse.md` | Exported Grok Build coding session transcript. |
| `docs/SPEC.md` / `SPEC.md` | Spec text, verbatim (root copy for the day kit). |
| `docs/ADDENDUM-A.md` | Addendum A (teams), verbatim. |
| `docs/REQUIREMENTS.md` | Numbered testable requirements (`R1`…). |
| `docs/COVERAGE.md` | Spec/addendum row → requirement id → test → status. |
| `docs/ARCHITECTURE.md` | Component and data-flow notes for the app. |
| `docs/DECISIONS.md` | Working decision log (merged into root `DECISIONS.md` for submission). |
| `docs/TESTING.md` | Test commands and slice coverage notes. |
| `docs/SECURITY-CHECKLIST.md` | Hardening checklist. |
| `docs/README.template.md` | Skeleton used to structure the submission `README.md`. |
| `.env.example` | Documented optional overrides; not required for `docker compose up`. |
| `docker-compose.test.yml` | Test-only override that publishes Postgres `5432` for host-side `npm test`. |

## Slice gate

For each requirement slice, in order:

1. Write the failing test first (name the requirement id).
2. Implement the smallest change that passes.
3. Full suite green (`npm test` with test db up).
4. `tsc` clean (`npm run build`).
5. `HEALTH_URL=http://127.0.0.1:8080/api/health ./scripts/check-compose.sh`
6. `./scripts/secret-scan.sh`
7. Close matching rows in `docs/COVERAGE.md`
8. Commit that slice alone (message names the requirement id)
9. Push the branch

## Spec and addenda tracking

- Original scored text lives verbatim in `SPEC.md` and `docs/SPEC.md`.
- Addendum A (nested teams) is copied verbatim to `docs/ADDENDUM-A.md`.
- Behavior is broken into stable ids in `docs/REQUIREMENTS.md` and tracked in `docs/COVERAGE.md`: core spec as **R1** onward; Addendum A as **R49–R57**.
- Spec-silent choices are logged in `docs/DECISIONS.md` and submitted as root `DECISIONS.md`.
