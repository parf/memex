# API

Subsystem 8 of [the MVP plan](README.md). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

The one door. Every surface (bus, MCP, CLI, web, syndication, desktop capture) does its work by calling the same operations, with the same access rules; which of them a caller gets depends on who it is, not on the surface. No surface reaches the database or a subsystem behind the API's back.

## MVP slice

One set of operations, named once ([Glossary.md](Glossary.md#proposed-names)):

- **Add**: a note or a link, optionally marked as research. Adds go to ingest through the note source and the link source, with the surface recorded ([№H27](DECISIONS.md#H27)).
- **Research**: ask for research on an item or a link; confirm a research suggestion.
- **Find**: search, feed, similar, show one item with its original, related items and research runs.
- **Trace**: the whole story of one item: its events, jobs, model calls with their bus message IDs, and what each cost ([№H55](DECISIONS.md#H55)).
- **Mark**: read, unread, starred; change an item's route; archive.
- **Sources** (admin): list, add, test, pause, resume, sync, reset position.
- **Confirm** (admin): an estimate waiting for a go; a parked job to retry or drop; a held-back item to release or purge.
- **Purge** (admin): remove one item everywhere ([Secrets.md](Secrets.md)).
- **Usage** and **status**: spending, cost per item, queue lengths, parked jobs, each source with its state and its "external models allowed" answer, the last backup check.

Each operation states which principals may call it and passes through [Access.md](Access.md); admin operations need the admin token, and each one writes its line in the audit log ([Ops.md](Ops.md)). Error answers are short and carry no item content.

## Already have

- Nothing built.

## Data

- **Needs:** the caller's identity from the surface that received the call.
- **Defines:** the list of operations and their rules. It writes audit-log lines; no other stored data.
- **Settings:** where the local endpoint and the web surface listen.
- **Secret names:** none of its own; it checks the tokens [Access.md](Access.md) issued.

## Interfaces

Offered inside the process to the bus surface and the web surface, and on a local endpoint to the CLI, MCP clients, syndication readers and desktop capture.

## Depends on

[Ingest.md](Ingest.md), [Connectors.md](Connectors.md), [Search.md](Search.md), [Enrichment.md](Enrichment.md), [Research.md](Research.md), [Access.md](Access.md).

## Not in MVP

Kept for later in [future/Api.md](future/Api.md).

- A published, versioned API for outside developers.
- Sharing operations; user and group management.
- Live updates pushed to clients.
