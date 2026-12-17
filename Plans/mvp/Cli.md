# CLI

Subsystem 11 of [the MVP plan](README.md). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

The `mmx` command (`memex` is a working alias, [№D59](DECISIONS.md#D59)): a first-class surface for people ([№D16](DECISIONS.md#D16)), the first surface that exists, and the place where setup and admin happen before the web surface can do them.

## MVP slice

Proposed command names ([Glossary.md](Glossary.md#proposed-names)); names only, nothing about their form is fixed.

- **In the skeleton:** add (a note), search (full text), show, status.
- **Then, as the stages land:** add with the research option, and research; sources (list, add, test, pause, resume, sync); confirm (estimates, research suggestions, parked jobs, held-back items); purge; usage (spending, cost per item and per research run); trace (the whole story of one item, [№H55](DECISIONS.md#H55)).

Everything goes through the API; the command never opens the database.

Short forms ([№D59](DECISIONS.md#D59)), in the command only, not in the text commands over the bus:

| Typed | Does |
|---|---|
| `mmx r <id, address or topic>` | research, with its flags |
| `mmx <http(s) address>` | research of that page; quote it when it holds `&` or `?` |
| `mmx "<topic with a space>"` | research of the topic |
| `mmx s <words>` | search |
| `mmx <unknown word> …` | an error with a hint; nothing is started |
| `mmx` | the help |

## Already have

- Nothing built. The npm token for a later publish is in the secrets catalog ([Secrets.md](Secrets.md)).

## Data

- **Needs:** the address of the local endpoint and a token.
- **Defines:** nothing stored.
- **Settings:** endpoint and token location for this user.
- **Secret names:** the admin token, in the admin's own configuration directory, readable by that user only. It is not shared with any AI client ([Access.md](Access.md)).

## Interfaces

Outside: the terminal. Inside: [Api.md](Api.md) only.

## Depends on

[Api.md](Api.md), [Access.md](Access.md).

## Not in MVP

Kept for later in [future/Cli.md](future/Cli.md).

- "Instant import" of a directory, a mailbox or a Google Drive folder straight from the command (№Q47).
- Installation from npm ([№H21](DECISIONS.md#H21)); the package name (№Q58).
- A quick-lookup window (see [Desktop.md](Desktop.md)).
