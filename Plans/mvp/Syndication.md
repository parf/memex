# Syndication

Subsystem 13 of [the MVP plan](README.md); called Feeds before [№D34](DECISIONS.md#D34). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

Published output: the stream of items offered to other programs (a reader, an agent) in a machine-readable form. The Feed screen inside the web surface belongs to [Web.md](Web.md); this subsystem is syndication.

## MVP slice

- One private syndication feed: the owner's newest items, with the same filters as the Feed screen.
- Each RSS entry carries the AI title and summary and a link to the Item screen.
- Read with a token made for that feed: read-only, good for nothing else, and sent in a request header or as basic authentication where the reader can, not in the address.

## Already have

- Nothing built.

## Data

- **Needs:** the feed query from [Search.md](Search.md), through the API.
- **Defines:** nothing stored.
- **Settings:** whether syndication is on; how many RSS entries it carries.
- **Secret names:** the reader's token ([Access.md](Access.md)).

## Interfaces

Outside: an address on the local endpoint. Inside: [Api.md](Api.md) only.

## Depends on

[Api.md](Api.md), [Search.md](Search.md), [Access.md](Access.md).

## Not in MVP

Kept for later in [future/Syndication.md](future/Syndication.md).

- Public syndication and syndication behind a login; a public page per feed.
- Syndication per tag, collection or saved search; an e-mail digest (№Q54).
