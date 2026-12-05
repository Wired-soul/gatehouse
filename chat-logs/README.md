# Chat logs

Submission requires the coding-session transcripts in this folder.

Export or paste each session here before you push. Include the kickoff, the twist, and the hardening pass at minimum. If the tool has no export, paste the transcript into a file.

## Names

`NN-tool-topic.md`

- `NN` is a two-digit sequence: `01`, `02`, `03`.
- `tool` is the agent or assistant, in lowercase: `grok`, `claude`, `cursor`.
- `topic` is a short slug: `kickoff`, `twist`, `hardening`.

Examples: `01-grok-kickoff.md`, `02-grok-twist.md`, `03-grok-hardening.md`.

## Before you commit

Remove secrets and personal info from the text. Then run:

```bash
./scripts/secret-scan.sh
```

The scan looks for keys, tokens, and email addresses. It does not find names, phone numbers, or street addresses. Read the log yourself for those.

This folder is not gitignored. The logs are part of the submission.
