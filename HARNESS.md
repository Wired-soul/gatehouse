# Harness

## Builder setup

- **Grok Build agent** on macOS, working primarily on `main`, building Gatehouse in requirement slices under the rules in **`AGENTS.md`** (source of truth).
- A separate docs worktree previously produced branch `docs/readme-harness` (root `README.md`, `HARNESS.md`, `DECISIONS.md`); that branch was merged into `main` at feature freeze.
- Cursor always-on rule: `.cursor/rules/harness.mdc` → follow `AGENTS.md`.

## Agent entrypoints

| Path | What it does |
| --- | --- |
| `AGENTS.md` | Source of truth: compose-only run path, test-first slices, security, twist procedure, definition of done. |
| `CLAUDE.md` | Short pointer: follow `AGENTS.md`. |
| `.cursor/rules/harness.mdc` | Always-on Cursor rule mirroring `AGENTS.md`. |
| `PLAN.md` | Day plan: data model, route build order, tests per slice. |

## Prompts, templates, scripts, chat logs

| Path | What it does |
| --- | --- |
| `prompts/01-kickoff.md` | Paste-at-start: SPEC/REQUIREMENTS, scaffold, then slices. |
| `prompts/02-twist.md` | Paste on addendum: stop features, diff requirements, tests then code. |
| `prompts/03-hardening.md` | Late-day hardening; no new features. |
| `prompts/04-submission.md` | Pre-deadline checklist: compose, tests, scans, docs, chat-logs. |
| `templates/Dockerfile.example` | Non-root Dockerfile pattern adapted into root `Dockerfile`. |
| `templates/docker-compose.example.yml` | App + db pattern adapted into root `docker-compose.yml`. |
| `scripts/check-compose.sh` | Fresh `docker compose up`, poll health, tear down. |
| `scripts/secret-scan.sh` | Greps the worktree for keys/tokens/emails; run before commits. |
| `scripts/load-check.sh` | Parallel curl status counts under load. |
| `chat-logs/README.md` | How to name and sanitize coding-session transcripts. |
| `chat-logs/01-grok-build-gatehouse.md` | Exported coding session transcript. |

## Spec and docs

| Path | What it does |
| --- | --- |
| `docs/SPEC.md` / `SPEC.md` | Spec text, verbatim (root copy for the day kit). |
| `docs/ADDENDUM-A.md` | Addendum A (teams), verbatim. |
| `docs/REQUIREMENTS.md` | Numbered testable requirements (`R1`…). |
| `docs/COVERAGE.md` | Spec/addendum row → requirement id → test → status. |
| `docs/ARCHITECTURE.md` | Component and data-flow notes. |
| `docs/DECISIONS.md` | Working decision log (merged into root `DECISIONS.md` for submission). |
| `docs/TESTING.md` | Test commands and slice coverage notes. |
| `docs/SECURITY-CHECKLIST.md` | Hardening checklist. |
| `docs/README.template.md` | Skeleton used to structure submission `README.md`. |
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
9. Push `main`

## Spec and addenda tracking

- Original scored text lives verbatim in `SPEC.md` and `docs/SPEC.md`.
- Addendum A (nested teams) is copied verbatim to `docs/ADDENDUM-A.md`.
- Behavior is broken into stable ids in `docs/REQUIREMENTS.md` and tracked in `docs/COVERAGE.md`: core spec as **R1** onward; Addendum A as **R49–R57**.
- Spec-silent choices are logged in `docs/DECISIONS.md` and submitted as root `DECISIONS.md`.
