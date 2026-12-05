# Twist

Paste this whole file into the coding agent when the mid-event change is announced. Paste the new text where indicated. Follow the twist steps in `AGENTS.md`.

---

The spec changed. Stop feature work. Do not edit application code until the requirements and the tests match the new spec.

```
TWIST:
<paste the twist text here>
```

1. Re-read `docs/SPEC.md` and the twist.
2. Append the twist to `docs/SPEC.md` under a new heading. Keep the original spec text above it.
3. Diff `docs/REQUIREMENTS.md` against the updated spec. Add new ids, edit changed ids in place, and mark dropped ids removed. Do not renumber.
4. List the requirement ids that are added, changed, and removed.
5. Update tests for those ids. Run the suite. Confirm the new and changed tests fail.
6. Then change application code until the suite passes. Validate input. Parameterized queries. Transactions for races. Tests for every new or changed endpoint.
7. Update `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/TESTING.md`, and `docs/SECURITY-CHECKLIST.md` where the twist affects them.
8. Run `./scripts/check-compose.sh` and `./scripts/secret-scan.sh`. Commit. The message names the requirement ids.
