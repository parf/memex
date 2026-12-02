# Search

Subsystem 6 of [the MVP plan](README.md). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

Finding things: by words, by meaning, by filters, and "more like this", in ranked order. It reads; it never writes items.

## MVP slice

- **Full-text search first**: it is part of the skeleton and works for every item, with or without vectors.
- **Hybrid search**: the keyword list and the vector list are merged by reciprocal rank fusion; the stored ranking signals and the viewer's own state are applied after the merge ([№H44](DECISIONS.md#H44)).
- **The visibility filter is inside both queries**, not a step after the top results are cut; counts, "similar" and related items are filtered the same way ([Access.md](Access.md)). A research run searches as the owner of its request.
- Vector results come from chunks and are rolled up per item; only vectors of the same model are compared ([№H41](DECISIONS.md#H41)).
- Filters: source, kind, category, importance, date, read, unread, starred, route, trust.
- "Similar to this item".
- The feed is the same thing with no query: newest or most important first, with the same filters ([№D26](DECISIONS.md#D26)).
- Search returns evidence (items and where they came from), not a written answer ([№H15](DECISIONS.md#H15)).
- **Measured**: a golden set of about 30 queries with their expected hits runs on every change of model, thresholds or weights; the score is recorded ([№H49](DECISIONS.md#H49)).

## Already have

- `#rag/memex` with keyword and semantic search over wiki pages. The MVP does not query it: the wiki folder is read by a folder source instead. The second option of [№Q89](QUESTIONS.md#Q89) would change that.

## Data

- **Needs:** the full-text index, vectors, enricher results, per-user state, the asking principal.
- **Defines and writes:** nothing on items. Golden-set queries and scores for search.
- **Settings:** weights of the ranking signals; default order of the feed.
- **Secret names:** none.

## Interfaces

Called through [Api.md](Api.md) by every surface, and by the AI Research Assistant ("what do we already hold on this subject").

## Depends on

[Storage.md](Storage.md), [Access.md](Access.md), [Enrichment.md](Enrichment.md) for vectors and signals, [Models.md](Models.md) to turn a query into a vector.

## Not in MVP

Kept for later in [future/Search.md](future/Search.md).

- Answers written from the stored items, with their references.
- "Why is this ranked here".
- Saved searches and collections.
- One search over memex items and `#rag` namespaces together.
