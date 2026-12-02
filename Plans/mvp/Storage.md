# Storage

Subsystem 2 of [the MVP plan](README.md). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

The database and the only code that touches it. Everything above asks storage for items, originals, indexes, state and jobs; nothing above knows which engine is underneath.

## MVP slice

- One database, in `~/var/memex/` by [№D11](DECISIONS.md#D11). Inside the Agent Bus sandbox only the agent's work directory is writable, so: the runner's `agents.json` disables the plain `memex` package and declares the instances `memex/core` (named `#memex@<host>`, `limits.disk` about 20G, a soft check) and `memex/triage`, `memex/enrich`, `memex/research`; the database lives in the runner work directory of `memex/core` (`<runner dir>/work/memex/core`), the only writable place in the sandbox and invisible to the executors; `~/var/memex` is a symlink pointing at it, for the CLI on the host and for backups, and stays the path people use. No new runner feature; the Agent Bus team applies the entry and reloads when M1 is deployed (2026-12-01) ([№Q102](RESOLVED.md#Q102)). The engine is decided from the evidence of [№M0](TODO.md#M0) ([№Q45](QUESTIONS.md#Q45)).
- Items, with a second item of the same source key refused.
- **Originals are append-only** ([№H51](DECISIONS.md#H51)): an update adds a new original with its content hash; the item points at the current one; nothing overwrites an original. Originals are kept so that a connector fix can re-parse old items (the reason given with №Q7: "so an adapter fix can re-parse old items"). Masked text, where the secret scan made one, is stored beside it as a derived text.
- A full-text index, and a vector index over chunks that point back to their item, each vector tagged with its model and size ([№H41](DECISIONS.md#H41)). Where vectors live is [№Q89](QUESTIONS.md#Q89).
- The job queue, with an item and its first jobs written in one step so neither exists without the other ([№H28](DECISIONS.md#H28)), and finished jobs kept as the item's history ([№H55](DECISIONS.md#H55)).
- One read function through which every read of items passes, with the visibility filter inside it ([№H54](DECISIONS.md#H54)).
- Per-user read, unread and starred state; source state; research runs; the usage record; the audit log; each kept for the subsystem that defines it.
- Removing one item everywhere on a purge ([Secrets.md](Secrets.md)).
- A backup made by the database itself, on request of [Ops.md](Ops.md) ([№H56](DECISIONS.md#H56)).
- Versioned structure: a fresh start creates it, a later start upgrades it, a second start changes nothing.

## Already have

- The data directory decision. Nothing built; `~/var/memex/` does not exist yet.

## Data

- **Needs:** the item model from [Core.md](Core.md); the result of [№M0](TODO.md#M0).
- **Defines:** the physical database, its structure and upgrades, the indexes. It writes everything, and defines the meaning of nothing else.
- **Settings:** for a server engine, how to reach it.
- **Secret names:** none while the database is embedded. A server engine adds one database password, kept as [Secrets.md](Secrets.md) says.

## Interfaces

One data-access layer used by ingest, enrichment, search, access and the AI Research Assistant. No other subsystem and no client reaches the database.

## Depends on

[Core.md](Core.md).

## Not in MVP

Kept for later in [future/Storage.md](future/Storage.md).

- A second engine, a remote team database, object storage for large bodies.
- Extracted attachment content.
- Retention rules: the MVP keeps everything.
