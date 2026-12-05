# Security checklist

Walk this during the hardening pass. Tick a box only after you have looked at the code. Record any exception in `docs/DECISIONS.md`.

- [ ] **Input validation.** Every field is checked for type, length, and allowed values before use. Path and query ids are checked too.
- [ ] **Authn and authz.** The spec's auth is enforced on every protected route. There is no account system the spec does not ask for.
- [ ] **Injection.** Queries are parameterized. No string-built SQL, shell, or HTML from raw input.
- [ ] **Races.** Read-modify-write and multi-row updates run in a transaction or one atomic statement.
- [ ] **Secrets.** `.env` is untracked. The image and the repo contain no passwords, tokens, or keys. `./scripts/secret-scan.sh` exits 0.
- [ ] **Rate limiting.** Public write routes have a simple limit, and the numbers are in the README. Skip this only when the spec has no public writes, and say so in `docs/DECISIONS.md`.
- [ ] **Errors.** Clients get a stable body and a status code. Responses contain no stack traces, file paths, or query text.
- [ ] **Headers.** HTTP responses set a conservative set: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and a frame policy that denies framing unless the spec needs it.
- [ ] **Dependencies.** Versions are pinned. No extra package for a job the standard library does.
- [ ] **Logging.** Logs have method, path, and status. They omit bodies, tokens, passwords, and personal data.
- [ ] **Containers.** The app runs as a non-root user. Compose uses the env file. Healthchecks pass. Secrets are not baked into the image.
