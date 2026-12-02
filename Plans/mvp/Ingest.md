# Ingest

Subsystem 3 of [the MVP plan](README.md). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

The one way in. Whatever arrives goes through the same steps and comes out as a stored item and its jobs. Ingest is fast and uses no model.

Since [№D4](DECISIONS.md#D4) ingest no longer contains the connectors ([Connectors.md](Connectors.md)). It knows nothing about mail, chats, files or web pages.

## MVP slice

**Every candidate comes from a source** ([№H27](DECISIONS.md#H27)): a mail, chat or folder source; the one note source and the one link source that receive adds from every surface; the internal research source.

The steps, in order, for every candidate:

1. Accept the candidate with what its connector reports: source key, sender (data only: what a source delivers is trusted, [№D49](DECISIONS.md#D49)), whether it carries the research marker, the surface it was added from, who could see it upstream.
2. Check the size cap; an original above it is kept as a record that says so. Compute the **content hash** of the source data: XXH3-64, the one fast hash used everywhere in memex ([№D40](DECISIONS.md#D40)).
3. Scan the text for secret-shaped strings ([Secrets.md](Secrets.md)). The original is never changed: a hit produces a masked derived text for models, search and display, and a real hit holds the item back for the admin ([№H51](DECISIONS.md#H51)).
4. Set owner and visibility from the source's defaults: private to its owner ([№D21](DECISIONS.md#D21)). Items made by a research run take them from the request ([№H26](DECISIONS.md#H26)).
5. Check the content hash: an arrival whose hash and size equal an original memex already holds is an obvious duplicate and is skipped. No new original, no jobs, no paid work; the existing item records that it was seen again, with this source and source key, and the connector is still answered "stored" ([№D40](DECISIONS.md#D40)). Then check the source key. A known key is an update or nothing, never a second item. An update adds a new original; it never lowers the item's trust and never replaces content with content from a different sender ([№H40](DECISIONS.md#H40)). An update whose content hash did not change starts no paid work ([№H24](DECISIONS.md#H24)).
6. Store the item, its original and its first jobs in one step: the free enrichers always; pre-classification for a trusted item from a source that allows external models; for every other item the route is set here without a model (content), which is the "route decided" that paid enrichers wait for ([№H43](DECISIONS.md#H43)).
7. Answer "stored" to the connector, so it can tell the upstream "received" ([№H29](DECISIONS.md#H29)).

A candidate that cannot be ingested at all leaves a "could not be ingested" record, so the upstream can still be told "received" and nothing is re-sent forever ([№H42](DECISIONS.md#H42)).

Edits and removals upstream arrive the same way: an edit is an update, a removal archives the item ([№H13](DECISIONS.md#H13)).

## Already have

- Nothing built. The older plan ended ingest with a step that passed items to the wiki; that is not in the MVP ([№H7](DECISIONS.md#H7)).

## Data

- **Needs:** candidates in the common model; the source's defaults and its trust verdict; the size caps from [Core.md](Core.md); the secret patterns from [Secrets.md](Secrets.md).
- **Writes:** items, originals, masked derived texts, attachment records, source keys and content hashes, how each item came in, held-back items, "could not be ingested" records, first jobs.
- **Settings:** none of its own; everything per upstream belongs to the source.
- **Secret names:** none.

## Interfaces

- In: the connector contract ([Connectors.md](Connectors.md)), and nothing else. The add operations of [Api.md](Api.md) reach ingest through the note and link sources.
- Out: the first jobs of each item, picked up by the worker ([Enrichment.md](Enrichment.md)); a "stored" answer to the connector.

## Depends on

[Core.md](Core.md), [Storage.md](Storage.md), [Access.md](Access.md) for the owner and visibility rule, [Secrets.md](Secrets.md) for the scan.

## Not in MVP

Kept for later in [future/Ingest.md](future/Ingest.md).

- Extracting attachments into items of their own.
- A review screen for held-back items beyond a plain list.
