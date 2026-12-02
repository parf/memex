# memex MVP data: what is kept, where, by whom

One line per kind of data: what it is, then the subsystem that **defines** it (says what it means) and, where that differs, the one that **writes** it (asks storage to write it) ([№H38](DECISIONS.md#H38)). Physically everything in the database is written by [Storage.md](Storage.md), and read through its single read function, which carries the visibility filter. Plan: [README.md](README.md). Words: [Glossary.md](Glossary.md). Field-level detail is deliberately absent ([№D5](DECISIONS.md#D5)).

✅ exists today · `[ ]` planned for the MVP · ⏸️ exists in the model, unused in the MVP · ❓ depends on an open question.

## Database

Place: `~/var/memex/` by [№D11](DECISIONS.md#D11); whether the sandbox lets `#memex` write there is [№Q102](RESOLVED.md#Q102).

The engine is decided from the evidence of [№M0](TODO.md#M0) ([№Q45](QUESTIONS.md#Q45)).

- [ ] items: one record per thing kept, the same common fields for every connector, connector-specific fields in one flexible field: defined by [Core.md](Core.md), written by [Ingest.md](Ingest.md)
- [ ] originals: what arrived, unchanged up to the size cap. A fetched page also keeps its fetch time and its `Last-Modified` and `ETag` headers, if sent ([№D38](DECISIONS.md#D38)). Append-only: an update adds a new original, and none is ever altered or masked ([№H51](DECISIONS.md#H51)): [Ingest.md](Ingest.md)
- [ ] derived texts: the body, and the masked text where the secret scan had a hit; each with the pattern version it was scanned with. Only derived text goes to models, search and display: [Ingest.md](Ingest.md), under the rules of [Secrets.md](Secrets.md)
- [ ] attachment records: name, type, size, hash; no extracted content in the MVP: [Ingest.md](Ingest.md)
- [ ] source keys and content hashes (XXH3-64, [№D40](DECISIONS.md#D40)), and the "seen again" records of skipped duplicates: [Ingest.md](Ingest.md)
- [ ] how an item came in: its source, the surface it was added from, whether a research run made it, its trust and the reason: written by [Ingest.md](Ingest.md) from what the connector reports
- [ ] owner and visibility of every item: the rule is defined by [Access.md](Access.md); written by [Ingest.md](Ingest.md) at ingest from the source's defaults; later changes go through [Access.md](Access.md)
- [ ] upstream audience: who could see the thing upstream (mail recipients, chat membership). Recorded, not enforced in the MVP ([№H57](DECISIONS.md#H57)): [Ingest.md](Ingest.md)
- [ ] sources: which connector, its settings, enabled or paused, default owner and visibility, position reached, state with its format version ([№H58](DECISIONS.md#H58)), last run, counts, last error (short, without content): [Connectors.md](Connectors.md)
- [ ] route of each item (content, research-suggested, ignore) with the labels it came from and their version: [Research.md](Research.md)
- [ ] research runs: request item, who started it and how, subject, state, references, the report: [Research.md](Research.md). The money a run spent is not stored here: it is summed from the usage record
- [ ] enricher results on an item: AI title and summary, category, tags, duplicate pointer, related items in both directions, ranking signals; each with the model, instruction version and input hash that made it, and a person's correction kept over a re-run ([№H50](DECISIONS.md#H50)): [Enrichment.md](Enrichment.md)
- [ ] vectors: per chunk of an item, each tagged with its model ([№H41](DECISIONS.md#H41)): written by [Enrichment.md](Enrichment.md), read by [Search.md](Search.md). In this database unless [№Q89](QUESTIONS.md#Q89) is decided otherwise
- [ ] full-text index: kept by [Storage.md](Storage.md), read by [Search.md](Search.md)
- [ ] job queue and job history: every job with its state, attempts and lease; events are carried as jobs, and finished jobs are kept as the item's history ([№H42](DECISIONS.md#H42), [№H55](DECISIONS.md#H55)). Defined by [Enrichment.md](Enrichment.md); the first jobs of an item are written by [Ingest.md](Ingest.md) together with the item ([№H28](DECISIONS.md#H28))
- [ ] usage record: every model call and every fetch, with purpose, size, cost, whether the input was cut, and the bus message ID of the call; never the text: [Models.md](Models.md)
- [ ] the daily limit, reservations and what is left ([№H47](DECISIONS.md#H47)): [Models.md](Models.md)
- [ ] model instructions and their versions: the text is defined by the subsystem that uses it ([Research.md](Research.md) for triage and reports, [Enrichment.md](Enrichment.md) for its enrichers); stored and versioned by [Models.md](Models.md)
- [ ] golden set: queries and items with their expected results, and the score of every run ([№H49](DECISIONS.md#H49)): [Search.md](Search.md) for the queries, [Enrichment.md](Enrichment.md) for the items with their expected route and category
- [ ] users: one record in the MVP, plus a test-only second user: [Access.md](Access.md)
- [ ] principals that are not people (bus agents, token clients), each with role and scope: [Access.md](Access.md)
- [ ] tokens, one per client, stored as hashes: [Access.md](Access.md)
- [ ] per-user item state (read, unread, starred): defined by [Access.md](Access.md); written when a surface calls the "mark" operations of [Api.md](Api.md)
- [ ] items held back by the secret scan (quarantine), waiting for the admin: [Ingest.md](Ingest.md), under the rules of [Secrets.md](Secrets.md)
- [ ] audit log: admin operations (sources, trust lists, settings, confirmed estimates, research runs started or confirmed, scopes widened, positions reset, purges): defined by [Ops.md](Ops.md), written by [Api.md](Api.md) as part of each operation
- ⏸️ people, groups and share links: in the model, empty in the MVP: [Access.md](Access.md)

## Settings, one owner each

Installation settings are in the settings file placed by [Ops.md](Ops.md); per-source settings are in the database with the source ([№H9](DECISIONS.md#H9)). A value-shaped secret is rejected in either ([Secrets.md](Secrets.md)).

| Setting | Defined by | Read by |
|---|---|---|
| data directory; bus names of the model agent, the fetch agent and the connector agents; size caps (stored original, model input) | [Core.md](Core.md) | all |
| how to reach the database when it is a server | [Storage.md](Storage.md) | none |
| per source: upstream, filter, owner and default visibility, the accept-from patterns it sets on the upstream subscription (mail), default tags, exclude list, "research requests accepted" and the research marker, "external models allowed", which enrichers run | [Connectors.md](Connectors.md) | ingest, AI Research Assistant, enrichment, models |
| the default exclude list for folders; the secret patterns and their version; which hits hold an item back | [Secrets.md](Secrets.md) | connectors, ingest |
| labels and instructions for triage; limits per research run; shape of the report | [Research.md](Research.md) | models |
| which enrichers are on for the installation; category list; thresholds for "near copy" and "related"; chunk size | [Enrichment.md](Enrichment.md) | none |
| daily limit; which model serves which purpose | [Models.md](Models.md) | enrichment, AI Research Assistant, search |
| weights of the ranking signals; default order of the feed | [Search.md](Search.md) | none |
| roles, scopes and the right to start research, per principal; networks that may open the web surface | [Access.md](Access.md) | API, web, bus |
| where the local endpoint and the web surface listen | [Api.md](Api.md) | web, CLI, MCP |
| which tools are offered to AI clients | [Mcp.md](Mcp.md) | none |
| whether syndication is on and how many RSS entries it carries | [Syndication.md](Syndication.md) | none |
| backup place, frequency and number kept; log level | [Ops.md](Ops.md) | none |

## Files on this host

- ✅ code: the checkout `~/src/memex/` (public repository `parf/memex`): [Ops.md](Ops.md)
- [ ] the installation settings file: placed by [Ops.md](Ops.md); no secret values in it
- [ ] backups: dumps made by the database itself ([№H56](DECISIONS.md#H56)), readable by their user only, outside any Git or synced folder ([№H37](DECISIONS.md#H37)). They hold everything the database holds, so a purged item leaves them only as old backups age out: [Ops.md](Ops.md)
- [ ] the result of the last backup check (restore to a scratch place and count): [Ops.md](Ops.md)
- [ ] logs: the Agent Bus runner's log of the agent, written through a redacting logger; no item text, no secret values, error texts short and without content: [Ops.md](Ops.md)
- ✅ evidence of [№M0](TODO.md#M0): what was tried, with dates and bus message IDs: [reports/](reports/m0-evidence-20261202.md.dist), written by the spike (the full report with message IDs is git-ignored)
- ✅ this plan: `Plans/mvp/` in the checkout ([№H17](DECISIONS.md#H17)); its host-specific facts in the git-ignored `Plans/mvp/Deploy.md`

## On Agent Bus

Kept by the bus or by the Agent Bus runner, not in the memex database.

- [ ] the agent record `#memex@<host>`: its access list and roles: [Bus.md](Bus.md)
- [ ] the agent's bus token: handed to the Agent Bus runner once and held by it: [Secrets.md](Secrets.md)
- [ ] the connector agents, one per connector, named `#memex/<connector>.in@<host>` ([№D45](DECISIONS.md#D45)): the inbox of each is the buffer its upstream agents deliver into, bounded and strict ([№H62](DECISIONS.md#H62)). ✅ `#memex/mail.in@<host>` is registered. No separate queue records exist. ❓ the folder connector agent waits for [№Q101](RESOLVED.md#Q101): FileScan cannot deliver to an agent today. [Bus.md](Bus.md) drains the inboxes; the upstream is told "received" only after the item is stored ([№H29](DECISIONS.md#H29))
- [ ] the executor agents `#memex/triage`, `#memex/enrich`, `#memex/research` and the core agent `#memex`: their inboxes hold jobs and results in transit ([№H61](DECISIONS.md#H61))
- [ ] subscriptions on upstream agents (mail folders, chats, FileScan instances): created by each source, listed in its settings by their IDs: [Connectors.md](Connectors.md)
- ✅ FileScan's own state per watched folder (what each subscriber confirmed): kept by the FileScan instance
- [ ] large files in transit: held for a limited time (one hour by default, according to the FileScan documentation) on the FileScan instance's own record; the folder connector downloads them in time and, when one has expired, stores "content unavailable" and asks FileScan to scan again

**Copies the bus side keeps, which memex cannot purge:**

- ✅ every mail, in the IMAP agents' local copy and on the mail server
- [ ] messages waiting in a connector agent's inbox carry full bodies; how long the bus keeps a delivered message is not known: a step of [№M3](TODO.md#M3)
- [ ] FileScan's temporary store holds whole files until they expire

## Held by other agents and services (memex reads, never defines)

- ✅ the mail itself: on the mail server and in the IMAP agents' local copy
- ✅ chat history: at Slack and Telegram
- ✅ the watched folders: on disk, with their projects
- ✅ credentials of every upstream: with its upstream agent ([Secrets.md](Secrets.md))
- ✅ the model provider key: with `#ai`
- ✅ the wiki's vectors and topic labels: in `#rag/memex`; untouched by the MVP
- item text sent to an external model: it leaves the host for the provider behind `#ai`, only from sources that allow it ([№H34](DECISIONS.md#H34)); what the provider keeps is outside memex

## Browser

- [ ] the session of the web surface ([№H33](DECISIONS.md#H33)): [Web.md](Web.md)
- [ ] view choices (filters, theme): [Web.md](Web.md)

## Never kept

- secret values, in any item field shown or sent on, setting, log line, bus message or page: rule and mechanisms in [Secrets.md](Secrets.md). An original that turned out to contain one is held back until the admin releases or purges it
- files from places the exclude list names (secret stores, environment files, key files): [Connectors.md](Connectors.md)
- anything written back to an upstream: memex changes no mail, chat, file or page in the MVP, with one exception, the "read" mark on a mail it has stored ([Connectors.md](Connectors.md))

## Data nobody defines yet

Found while tracing the four journeys; each is a question or a step of the spike, not a guess.

- a mail larger than the forward limit of 256 KiB: whether it arrives cut, as a notice, or not at all: [№M0](TODO.md#M0), then [№M5](TODO.md#M5)
- what a Slack or Telegram forward contains, and what is lost while memex is down: [№M0](TODO.md#M0), then [№M6](TODO.md#M6)
- how FileScan delivers to the folder connector agent at all ([№Q101](RESOLVED.md#Q101)), and whether a FileScan instance that feeds RAG takes a second subscriber: [№M0](TODO.md#M0)
- a link inside a mail or chat message: who notices it and has it fetched: [№Q96](QUESTIONS.md#Q96)
- where references for a bare research topic come from: [№Q98](QUESTIONS.md#Q98), [№H52](DECISIONS.md#H52)
- where the Voyage key really is (the catalog names an agent that is not in the agent listing): a step of [№M3](TODO.md#M3)
