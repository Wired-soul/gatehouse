# App name

_One paragraph: what it is, from the spec._

## Quick start

```bash
cp .env.example .env
docker compose up --build
```

The app listens on `http://127.0.0.1:8080`. Change this line if the spec uses another port.

## Config

| Variable | Purpose |
| --- | --- |
| `PORT` | Host and container port |
| `POSTGRES_USER` | Database user |
| `POSTGRES_PASSWORD` | Database password. Set it in `.env`. Do not commit `.env`. |
| `POSTGRES_DB` | Database name |

## API

_Method, path, request, response, and status codes. Copy them from the spec._

## Testing

_The test command, and what the suite covers. See `docs/TESTING.md`._

## Architecture

_Short summary. The detail lives in `docs/ARCHITECTURE.md`._

## Security notes

_Validation, auth, queries, transactions, headers, and where secrets live._

## Load notes

_Paste the `scripts/load-check.sh` counts. Name the limits you set._

## Known limits

_What the app does not do. Stay inside the spec._

## How the harness was used

Coding agents followed `AGENTS.md`. Kickoff, twist, and hardening used the prompts in `prompts/`. Session transcripts are in `chat-logs/`.
