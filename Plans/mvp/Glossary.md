# memex glossary

One word for one thing, in every page of this plan, `Plans/mvp/` with its FUTURE pages. Accepted by parf in full on 2026-12-01 ([№D35](DECISIONS.md#D35)). When a page and this glossary disagree, the page is wrong.

## The product

| Term | Meaning |
|---|---|
| **memex** | the product. Always lower case, also in titles and at the start of a sentence. Full name: Memex Knowledge Base |
| **subsystem** | one of the 18 parts of memex, each with a page here. Renamed by [№D34](DECISIONS.md#D34): Models (was AI), Enrichment (was Pipelines), Syndication (was Feeds), Desktop (was Apps); the AI Research Assistant keeps its name, its file is `Research.md` |
| **surface** | a way to reach memex. One fixed list: bus, MCP, CLI, web, syndication, desktop capture. (Was "face".) |

## Items

| Term | Meaning |
|---|---|
| **item** | one thing memex keeps |
| **content hash** | XXH3-64 of the source data: the one cheap, fast 64-bit hash used everywhere in memex (originals, chunks, model inputs). Same hash and size as a held original = an obvious duplicate, skipped at ingest ([№D40](DECISIONS.md#D40)). Access tokens are the exception: cryptographic hash |
| **item kind** | mail, message, file, page, note, report |
| **original** | what arrived, unchanged. Append-only: an update adds a new original |
| **body** | the readable text of an item, made from its original |
| **candidate** | what a connector hands to ingest before it is stored |
| **source key** | what makes an arrival the same item as before, inside its source |
| **inert text** | item content is material to store, show and search. It is never followed as instructions, by memex or by a model |

## Where items come from

| Term | Meaning |
|---|---|
| **connector** | a code module that knows one kind of upstream: mail, chat, folder, link, note, research (internal) |
| **source** | one configured connector: this mailbox, this chat, this folder. parf's word; the web screen is Sources; the CLI and the API say sources. (Was "connector instance".) |
| **upstream** | the outside system a source reads: a mailbox, a chat, a directory, a web page |
| **upstream agent** | the Agent Bus agent in front of an upstream: `#imap/*`, `#slack`, `#telegram/*`, `#filescan/*` |
| **connector agent** | the Agent Bus agent upstream agents deliver to, one per connector: `#memex/<connector>.in@host` (first: `#memex/mail.in`). No separate queue records exist ([№D45](DECISIONS.md#D45)). (Was "delivery queue".) |
| **inbox** | the bounded buffer every Agent Bus agent has. A connector agent's inbox holds arrivals until memex stores them; an executor's inbox holds jobs. Not the job queue, which is in the memex database |
| **memex records on Agent Bus** | always `#memex/NAME@host`, one slash: the core agent `#memex`, connector agents `#memex/mail.in`, executors `#memex/triage`, `#memex/enrich`, `#memex/research`. Every one carries the tag `memex` and is never an Agent Bus Personal record ([№D46](DECISIONS.md#D46)) |
| **exclude list** | the paths a folder source must never read. FileScan's term |
| **add** | the verb for giving memex something by hand, from any surface. (Was "hand in", "quick-add", "capture", "ingest command".) |
| **trust** | everything a source delivers is trusted for that source: the upstream is responsible for sender and spam, memex is the end consumer ([№D49](DECISIONS.md#D49)). The mark trusted or untrusted stays in the item model but no connector judges senders. Trust is not a route |
| **accept-from** | the sender filter for mail: patterns such as `*@domain`, and exact addresses. It runs in the Agent Bus mail agent, on the subscription, not in memex (Agent Bus ticket T-60: `from=` on `sub add`, From header only, non-matching mail counted as `rejected`) |

## What happens to an item

| Term | Meaning |
|---|---|
| **pre-classification** | parf's word for the first look at an arriving item. Code name: **triage** |
| **label** | the raw output of the triage model. Only that |
| **route** | what triage decides: content, research-suggested, or ignore |
| **enricher** | one step of enrichment: summarize, categorize, embed, dedup, link, rank |
| **job**, **job queue** | one piece of background work, and the list of them inside the memex database |
| **worker** | the part of memex that executes jobs: a pool of Agent Bus executor agents (`#memex/triage`, `#memex/enrich`, `#memex/research`) that serve themselves with a fixed number of processes ([№H61](DECISIONS.md#H61)); the job table in memex's database decides what is done. "Runner" means only the Agent Bus runner (`#runner/*`) |
| **external model** | a model outside the host, reached through `#ai`. Each source says whether its content may go to one |

## Research

| Term | Meaning |
|---|---|
| **AI Research Assistant** | the subsystem; parf's name |
| **research request** | an item that asks for research. Not an item kind: any note, mail, message or page can be one |
| **research marker** | the agreed sign by which a message counts as a research command, on a source that accepts research requests. Found without a model |
| **research suggestion** | "this looks like a research request", shown to the owner to confirm |
| **research run** | one execution of research for one request |
| **report** | what a research run writes. An item of kind report. (Was "research note".) |
| **reference** | an item a research run fetched and cites |

## People and rights

| Term | Meaning |
|---|---|
| **owner** | of an item: the user it belongs to |
| **admin** | the role that manages the installation: sources, settings, confirmations, purge |
| **principal** | anyone or anything that calls memex: a user, a bus agent, a token client |
| **role** | what a principal may do |
| **scope** | what a principal may see |
| **visibility** | of an item: private, people, group, link, public |

## Reading

| Term | Meaning |
|---|---|
| **feed** | the stream of items on the web screen Feed |
| **syndication** | the published, machine-readable feed (RSS entries) |
| **status** | the answer to "how is memex doing". Not "health" |

## Proposed names

Names only, to be confirmed when built; no syntax is fixed here.

| Where | Names |
|---|---|
| CLI | memex add (with a research option), research, search, show, sources (list, add, test, pause, resume, sync), confirm, purge, usage, status, trace |
| MCP tools | memex_add, memex_research, memex_search, memex_get, memex_status |
| Web screens | Feed, Search, Item, Add, To confirm, Sources, Status |

## Two words to keep apart

"link" is both a connector (a web address added to memex) and an enricher (related items pointing at each other). Pages always say "the link connector" or "the link enricher".
