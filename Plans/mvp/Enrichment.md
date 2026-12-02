# Enrichment

Subsystem 4 of [the MVP plan](README.md); called Pipelines before [№D34](DECISIONS.md#D34). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

The work done on every item after it is stored, and the worker that executes it. Several independent steps, the **enrichers**, running in parallel ([№D23](DECISIONS.md#D23)). parf's words name five, with "like": AI summary, dedup, interlink, ranking, classification. The split table he approved adds embeddings and entities; embed is built here because the link enricher and semantic search need it (dedup now uses text fingerprints, [№D40](DECISIONS.md#D40)), and entities are deferred.

## MVP slice

**The six enrichers**

| Enricher | MVP form | Paid |
|---|---|---|
| summarize | a short AI title and summary; **required** ([№D39](DECISIONS.md#D39)) | yes |
| categorize | one category from a short list and a few tags; **required** ([№D39](DECISIONS.md#D39)) | yes |
| embed | vectors for chunks of the item's text, each pointing back to the item ([№H41](DECISIONS.md#H41)) | yes |
| dedup | exact copies are already skipped at ingest by the XXH3-64 content hash ([№D40](DECISIONS.md#D40)); here: near copies by text fingerprints, marked, never merged | no |
| link | related items in both directions, from vector neighbours and explicit links | no, but needs embed |
| rank | stored signals: recency, trust, duplicate and noise penalties, one importance level | no |

**When they start** ([№H43](DECISIONS.md#H43))

- The free ones (dedup, rank by recency, the full-text index) start at ingest, for every item, trusted or not. A pre-classification outage does not stop them.
- The paid ones wait for "route decided", and run only for trusted items from sources that allow external models ([№H34](DECISIONS.md#H34)). Ignored items get none.
- Paid work is as few calls as [№D31](DECISIONS.md#D31) allows: one Jev call gives route, category and tags (so pre-classification and categorize share a call); one text call gives title and summary; the embedding is separate. Whether one call can do all of it is checked in [№M0](TODO.md#M0).

**The worker and the job queue** ([№H42](DECISIONS.md#H42))

- Jobs are in the database. The worker is fixed pools of Agent Bus executor agents that serve themselves, several processes each sharing one inbox ([№D42](DECISIONS.md#D42), [№H61](DECISIONS.md#H61)); pools started on demand are not available on Agent Bus, and pool size is tuned by a reload. The job table stays the source of truth. memex sends a job with its id as the topic and takes the result on the same topic; a result is idempotent per job id, each executor enforces its own run cap, since Agent Bus ends no long run for it, and the lease is longer than that cap, and a resend after a lost message can repeat a paid call, which the budget counts. The lease sweep runs on an Agent Bus schedule. Independent jobs run at the same time; one failing or slow enricher does not block the others or the item.
- **Flow control is the bus buffers** ([№D44](DECISIONS.md#D44)): memex sends pending jobs to an executor's inbox for as long as it accepts; a full inbox refuses, the job stays pending in the table with no attempt counted, and memex tries again shortly. No other throttle is built. Proposed sizes: [№H62](DECISIONS.md#H62).
- A job has a capped number of attempts with growing pauses, then is parked as failed and shown under "To confirm" and in the status. A running job holds a lease it must renew.
- At most one pending enrichment per item; a newer version of the item replaces the pending job. Adds go before backfills.
- Finished jobs are kept as the item's history ([№H55](DECISIONS.md#H55)).
- If the database ends up a PostgreSQL server, an existing queue library is used and memex writes no worker of its own; a minimal own worker only for the embedded engine.
- The pre-classification job and the research pipeline ([Research.md](Research.md)) run in the same worker.

**Results that can be trusted and repeated**

- What a model returns is checked by code: categories and tags only from the configured sets, fixed shapes and lengths; anything else is a failed job ([№H48](DECISIONS.md#H48)).
- Every result records the model, the instruction version and the input hash. A person's correction is never overwritten. Stale means "made by a version that is not the current one" ([№H50](DECISIONS.md#H50)).
- A golden set of about 50 items with their expected route and category runs on every change of instructions, model or thresholds, and its score is recorded ([№H49](DECISIONS.md#H49)).

**Guarded paid work.** The principle is parf's ([№D24](DECISIONS.md#D24)); the mechanics are a hypothesis ([№H24](DECISIONS.md#H24)). Nothing paid starts in bulk by itself: a re-run of a source or of everything, the first load of a folder, a mail backlog and the re-deriving of stale results each show an estimate (items, calls, expected cost) and wait for the admin's confirmation. One item is free to start. A changed item re-runs paid enrichers only when its content hash changed. The daily limit pauses the work, which resumes when the limit resets.

## Already have

- parf's approval of parallel pipelines. Nothing built.
- Jev, text models and embeddings reachable through `#ai` according to its documentation; one embedding call is tried in [№M0](TODO.md#M0) ([№Q89](QUESTIONS.md#Q89)).

## Data

- **Needs:** the stored item; the route; model access through [Models.md](Models.md).
- **Defines and writes:** every enricher result on an item, with what made it; job state per item and enricher; the job queue; vectors, unless they live in `#rag` ([№Q89](QUESTIONS.md#Q89)); golden-set scores for enrichment.
- **Settings:** which enrichers are on for the installation; the category list; thresholds for "near copy" and "related"; attempts and pauses for jobs; the settle time. Which enrichers run for one source is that source's setting ([Connectors.md](Connectors.md)); the daily limit belongs to [Models.md](Models.md).
- **Secret names:** none.

## Interfaces

- In: jobs written by ingest; "route decided"; "estimate", "confirm" and "re-run" operations from [Api.md](Api.md).
- Out: "enricher result ready"; results read by [Search.md](Search.md) and shown by the surfaces; job history for the trace.

## Depends on

[Core.md](Core.md), [Storage.md](Storage.md), [Models.md](Models.md). The worker is built first ([№M22](TODO.md#M22)); pre-classification runs in it ([№M9.1](TODO.md#M9.1)); the paid enrichers wait for the route ([№M10](TODO.md#M10)).

## Not in MVP

Kept for later in [future/Enrichment.md](future/Enrichment.md).

- An entities enricher: the people, projects and organizations an item mentions (in the approved split, deferred).
- Trial runs on a sample with old and new results side by side.
- Per-run spending limits for re-runs beyond the daily one.
- Merging duplicates; a review queue for them.
- Enrichers added by third parties.
