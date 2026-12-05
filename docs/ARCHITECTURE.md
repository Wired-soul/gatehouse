# Architecture

Fill this in at kickoff, before feature code. Replace every placeholder. Keep it current when behavior changes.

## Overview

_One paragraph: what the app does, in the spec's words._

## Components

| Piece | Responsibility |
| --- | --- |
| app | _process that serves the spec_ |
| db | _Postgres, or "removed" if the spec needs no database_ |

## Data flow

_Request path from client to store and back. Name the real routes._

```mermaid
flowchart LR
  Client[Client] --> App[App]
  App --> Db[Postgres]
```

Replace this diagram with the real one.

## Key decisions

Point at entries in `docs/DECISIONS.md`. Do not restate them here.

## Failure modes

- App process exits: `restart: "no"` in the example compose, so the failure stays visible. _Say what the app does on a bad request._
- Database unavailable: the app waits on the db healthcheck. _Say how the app responds if the database errors after startup._
- Bad input: rejected at the boundary. _Name the status code._

## Scaling notes

One app process and one Postgres volume is the event setup. _Say what breaks first under load, and what you bounded (body size, list size, rate limit)._
