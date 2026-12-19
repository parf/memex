# memex: MVP, high level plan

**Start with the [constitution](../CONSTITUTION.md):** the project's foundational rules, which must never be broken.

memex is short for Memex Knowledge Base ([№D9](DECISIONS.md#D9)).

> ‼️ **Agent Bus is a required component of memex** ([№D37](DECISIONS.md#D37)), in the product and not only in the MVP. Mail, chat and folders reach memex through Agent Bus agents that already run on parf's host ([№D2](DECISIONS.md#D2)). That models are reached the same way is decided for Jev ([№D31](DECISIONS.md#D31)) and a hypothesis for the rest ([№H4](DECISIONS.md#H4), tried in [№M0](TODO.md#M0)). Components that others can reuse are built as Agent Bus agents and called by memex; the candidates are a hypothesis ([№H60](DECISIONS.md#H60)): the fetch agent with its guard, web search for research, possibly the job queue and secret-pattern scanning.

Written by Fable on 2026-12-01, with review rounds 1 and 2 and parf's decisions [№D33](DECISIONS.md#D33) to [№D36](DECISIONS.md#D36) to [№D43](DECISIONS.md#D43) applied. High level only: no code, no field lists, no formats ([№D5](DECISIONS.md#D5)). Nothing is built yet.

**This plan (`Plans/mvp/`) holds only what is built now** ([№D32](DECISIONS.md#D32)). The older plans (the older plan `Plans/memex/` and the brainstorm threads) are outdated in places, questions and decisions included; they were removed from the owner's wiki on 2026-12-09 (the owner keeps a backup) and are not part of this repository. Older question IDs №Q1 to №Q87 and older task IDs A.1 to F.6 point there; [QUESTIONS.md](QUESTIONS.md#older-questions-needed-for-the-mvp) copies the older questions the MVP still needs, with their options. Everything that is not MVP is in [FUTURE.md](FUTURE.md), with one page per subsystem in [future/](future/) under the same file names as here; a coverage map, kept in the owner's wiki, shows where every older section, question and task went. The older folders were archived only after that harvest was checked ([№M21](DONE.md#M21)). Where the older plans and this one differ, this one holds ([№H20](DECISIONS.md#H20)).

Host-specific facts (agent and mailbox names, access lists, subscriptions, where secrets are kept) are not in these pages: [Deploy.md.dist](Deploy.md.dist) is the template, and the real values are in the git-ignored `Deploy.md` next to it.

Three kinds of statement are kept apart: what **parf decided** (№D…), what the plan **assumes** (a hypothesis, №H…, never a decision), and what is **known about the host**. For the last kind the plan's evidence today is the Agent Bus documentation and the hand-over notes, not a try by memex; such statements say so and are confirmed or corrected by the spike [№M0](TODO.md#M0). Both ID lists are in [DECISIONS.md](DECISIONS.md); the words are in [Glossary.md](Glossary.md).

## Goal

One memex agent on parf's host that takes in what arrives by mail, by chat, from folders and as added links, notes and research requests; keeps each thing as an item in one database; recognises which arrivals are research requests and does the research; enriches every item with several enrichers running in parallel; and lets parf and his agents find it all again from the bus, the terminal, an AI client and the browser.

It is the smallest version that contains **every** core system ([№D3](DECISIONS.md#D3)): nothing is left out, each subsystem is cut down to a slice. It is built for one user in a way a second user would not break ([№D13](DECISIONS.md#D13), [№H8](DECISIONS.md#H8)).

## How it is built: a walking skeleton

parf: "D3 + сквозной путь" ([№D33](DECISIONS.md#D33)). All subsystems stay; the order is a path that works end to end early and is widened step by step. Full list with acceptance: [TODO.md](TODO.md#suggested-order).

1. **Evidence** ([№M0](TODO.md#M0)): a spike tries the things this plan only knows from documentation, and the database and model questions are decided from what it finds.
2. **Skeleton** ([№M1](TODO.md#M1), [№M2](TODO.md#M2), [№M3](TODO.md#M3)): the agent, one database, add a note from the CLI or the bus, find it by full-text search, one admin token, an owner on every item.
3. **First real source** ([№M7](TODO.md#M7)): the wiki folder through the folder connector agent's inbox (waits for the Agent Bus ticket T-58, [№Q101](RESOLVED.md#Q101)).
4. **Paid enrichment behind the daily limit** ([№M22](TODO.md#M22), [№M17](TODO.md#M17), [№M9.1](TODO.md#M9.1), [№M10](TODO.md#M10)).
5. **Finding** ([№M18](TODO.md#M18)): hybrid search measured by a golden set, and a trace per item.
6. **Mail as the second connector, then the connector contract drawn from the two** ([№M5](TODO.md#M5), [№M4](TODO.md#M4)).
7. **Link and research** ([№M8](TODO.md#M8), [№M9.2](DONE.md#M9.2)).
8. **The web surface** ([№M15](TODO.md#M15)), then the remaining slices and the final soak.

The plan carries no durations ([№D36](DECISIONS.md#D36)): it is built by AI coding agents, the whole is a few days of work and the spike a matter of hours. The order is there for early feedback and to catch a wrong hypothesis, not for the calendar.

## The parts

| Part | Decided by |
|---|---|
| Ingest of mail and messaging from Agent Bus agents | [№D2](DECISIONS.md#D2) |
| Ingest of folders, with what already exists | [№D2](DECISIONS.md#D2) |
| A link leads to research | [№D2](DECISIONS.md#D2) |
| An AI Research Assistant, with pre-classification by Jev and a research pipeline | [№D30](DECISIONS.md#D30), [№D31](DECISIONS.md#D31) |
| Enrichment: several steps, in parallel (parf's word: pipelines) | [№D3](DECISIONS.md#D3), [№D23](DECISIONS.md#D23), [№D34](DECISIONS.md#D34) |
| All core systems | [№D3](DECISIONS.md#D3) |
| Every ingest channel a connector with its own settings | [№D4](DECISIONS.md#D4) |
| Secrets, starting with the ones that exist | [№D8](DECISIONS.md#D8) |

## The journeys, end to end

Four journeys with the same middle. A **source** (one configured connector) turns an arrival into a candidate (what a source delivers is trusted: the upstream is responsible for sender and spam, [№D49](DECISIONS.md#D49)); **ingest** computes the content hash (XXH3-64, [№D40](DECISIONS.md#D40)), skips an obvious duplicate, and stores the rest once, with its original, private to its owner, together with its first jobs; **pre-classification** decides its route; the **enrichers** add to it; **search** and the surfaces show it. Only the first step differs.

Four rules hold on every journey, all of them hypotheses:

- **Nothing paid starts in bulk by itself** ([№H24](DECISIONS.md#H24)): a first folder load, a mail backlog or a large re-run is stored at once and enriched only after the admin confirms an estimate.
- **Content goes to an external model only where the admin allowed it** for that source, off by default for mail, chat and folder sources ([№H34](DECISIONS.md#H34)). Where it is off, the item is stored and found by keywords, and gets no AI enrichment until the admin switches it on. The add-a-source form asks the question explicitly and the status shows the answer for every source.
- **The upstream is told "received" only after the item is stored** ([№H29](DECISIONS.md#H29)).
- **The original is never altered** ([№H51](DECISIONS.md#H51)): an update adds a new original, and a secret found in one is masked in a derived text, not in the original.

### 1. Mail and messaging

1. A mail reaches a connected mailbox, or a message is written in a connected chat. Which ones is not agreed yet ([№Q92](RESOLVED.md#Q92), №Q12); the candidates are `<mailbox>`, one Telegram chat and one Slack channel.
2. The upstream agent (`#imap/<account>`, `#telegram/<owner>`, `#slack`) forwards it to `#memex@<host>`, because the source subscribed there. The mailbox password and the chat tokens stay with those agents; memex never sees them.
3. The mail or chat connector turns the forward into a candidate. A mail is keyed by mailbox, folder validity and message number ([№H40](DECISIONS.md#H40)). The connector judges no sender: every upstream is responsible for what it delivers ([№D49](DECISIONS.md#D49)). Which mail is forwarded at all is the accept-from filter on the Agent Bus subscription, patterns such as `*@domain` ([№D48](DECISIONS.md#D48); Agent Bus ticket T-60, accepted).
4. Ingest checks size and source key, scans for secret-shaped strings, stores item, original and first jobs together.
5. The connector confirms upstream: a stored mail is marked read.
6. Pre-classification routes it; the enrichers add title, summary, category, related items, rank.
7. It appears in the feed and in search.

From the Agent Bus documentation, not yet tried by memex: an IMAP forward goes to an agent (the mail connector agent `#memex/mail.in@<host>`), carries the mail text up to 256 KiB, is sent once and never repeated, and older mail is not replayed. So the mail connector also catches up at start and on an Agent Bus schedule, from the position it saved. From the AB expert Q&A r2, §4 and §6: a mail above 256 KiB is not forwarded and is fetched in parts by catch-up, which pages by date because the IMAP agent has no query by UID; chat forwards are text only, and edits and removals are not forwarded. Each is tried once in [№M0](TODO.md#M0).

### 2. Folders

1. A FileScan instance already watches a directory (today: `#filescan/memex` for the wiki, `#filescan/mdhouse` for mdhouse), set up with the required exclude list ([Secrets.md](Secrets.md)).
2. The folder source subscribes the **folder connector agent** `#memex/folder.in` to it ([№D45](DECISIONS.md#D45)). FileScan sends every new, changed and removed file there, starting with the whole existing folder, and resends what was not confirmed.
3. memex drains that agent's inbox. Small text files arrive whole; a larger one is downloaded from FileScan's temporary store.
4. The folder connector checks each path against the exclude list again, then turns each message into a candidate keyed by folder and path. A changed file updates its item and adds an original; a removed file archives it ([№H13](DECISIONS.md#H13)).
5. Ingest stores it, as in journey 1; the file change is confirmed to FileScan after that.
6. The first load of a folder waits for a confirmed estimate before anything paid runs. Later changes are enriched as they come, and only when the content really changed.

From the Agent Bus documentation, not yet tried by memex: FileScan sends to a queue or to RAG only and refuses any other agent, while [№D45](DECISIONS.md#D45) says there are no queue records: every agent is its own queue. That is the FileScan gap, open in [№Q101](RESOLVED.md#Q101) (suggested: FileScan accepts an agent that confirms each file). One FileScan instance watches one directory, which the node owner lists for it. Tried in [№M0](TODO.md#M0): delivery to the folder connector agent as a second subscriber next to RAG, once the gap is closed. Open too: who sets up an instance for a new folder ([№Q91](QUESTIONS.md#Q91)). This is read as the "already have" of [№D2](DECISIONS.md#D2): the watching exists, the connector agent and the connector do not.

### 3. A link, then research

parf: "URL ingest => research => Generic Data Ingest" ([№D38](DECISIONS.md#D38)). A link is a research flow, and what the research produces enters through the generic ingest like any other data.

1. A link is added: by a bus message to `#memex@<host>`, the CLI, an AI client through MCP, the web screen Add or desktop capture. All of them go through one link source, with the surface recorded on the item, and trust comes from who is calling ([№H27](DECISIONS.md#H27)). A link inside a mail or chat message is a different case, not settled yet ([№Q96](QUESTIONS.md#Q96)).
2. The link connector fetches the page once, under the fetch guard ([№H32](DECISIONS.md#H32)), makes the readable text the body and keeps the fetched original, with the time it was fetched and the `Last-Modified` and `ETag` headers if the server sent them ([№D38](DECISIONS.md#D38)). The same page has one item, whichever source it came through ([№H45](DECISIONS.md#H45)). It goes through the bundled Agent Bus agent `#fetch`, which has that guard built in and must first be enabled ([№H5](DECISIONS.md#H5)).
3. Ingest stores it, as in journey 1.
4. A link added by someone who may start research (the admin, or a principal given that right) starts a research run on it: research is the default for links ([№D38](DECISIONS.md#D38)). A link from anyone else is stored and becomes a research suggestion for the owner to confirm; a label alone starts nothing ([№H25](DECISIONS.md#H25)).
5. The research run, as the plan assumes it until [№Q88](RESOLVED.md#Q88) is answered ([№H6](DECISIONS.md#H6)): the AI Research Assistant looks at what memex already holds on the subject, studies the page, fetches only addresses it was given ([№H39](DECISIONS.md#H39)), gives each to ingest as a reference, and writes a report whose claims cite their references ([№H46](DECISIONS.md#H46)).
6. What the run stored is enriched like any content, and starts no further research ([№H26](DECISIONS.md#H26)).

### 4. A research request without a link

parf: "у нас многие ingest задачи будут проходить как research" ([№D30](DECISIONS.md#D30)). The request is "research X", added from any surface or arriving as a mail or chat message.

1. It is stored as an item of its kind: a note, a mail, a message. A research request is not an item kind.
2. It becomes a research request ready to run if it was added as research by someone who may start it, or is a message that carries the research marker, on a source that accepts research and allows external models. Anything else that merely looks like a request becomes a research suggestion ([№H25](DECISIONS.md#H25)).
3. **Whether the run can happen in the MVP depends on the spike** ([№H52](DECISIONS.md#H52)): research in the MVP is link-based first. A run on a bare topic needs a way to find references ([№Q98](RESOLVED.md#Q98)); if [№M0](TODO.md#M0) shows that an online model through `#ai` can search, the run searches, fetches what it was given and writes its report; if not, the request is stored, says why it cannot run, and waits for a link.
4. A run stops at its caps on references and money and says so. Sending the same request again is a new run.

What a research run produces, and whether memex or an agent session does the work, is the main open point of this plan: [№Q88](RESOLVED.md#Q88). The practice it is modelled on is the wiki's own "Auto-summary" and "Research tickets" workflows.

## Pre-classification and enrichment

- **Pre-classification** (code name: triage) is a call to **Jev** through `#ai@<host>` ([№D31](DECISIONS.md#D31)) for every arrival that is trusted and may go to an external model. It gives the item's route: content, research-suggested, or ignore. The labels are a setting ([№Q96](QUESTIONS.md#Q96)). It is paid, counted against the daily limit, retried when it fails, and waits when the limit is reached.
- **Free work starts at ingest; only paid work waits for the route** ([№H43](DECISIONS.md#H43)), and an item costs as few paid calls as possible: the plan's hypothesis is one Jev call for route, category and tags, one text call for title and summary, and the embedding. Whether one Jev call can do that is tried in [№M0](TODO.md#M0).
- **The enrichers** are six: summarize, categorize, embed, dedup, link, rank ([№D34](DECISIONS.md#D34)). **Classification and summary are required** for every enriched item ([№D39](DECISIONS.md#D39)); the other four as planned. parf named five kinds of work, with "like" ([№D23](DECISIONS.md#D23)); embedding comes from the split table he approved, as does an entities step, which is deferred. They are independent; one failing does not block another or the item.
- **The research pipeline** runs in the same worker, for research runs.
- **Paid work is guarded.** The principle is parf's ([№D24](DECISIONS.md#D24)); the mechanics are hypotheses: an estimate and a confirmation ([№H24](DECISIONS.md#H24)), a daily limit from which money is reserved before a call and settled after ([№H47](DECISIONS.md#H47)).
- **Results are checked and measured**: what a model returns is validated by code ([№H48](DECISIONS.md#H48)), every result says what made it ([№H50](DECISIONS.md#H50)), and a golden set scores triage, categories and search on every change ([№H49](DECISIONS.md#H49)).
- Everything a source delivers is trusted for that source ([№D49](DECISIONS.md#D49)); the untrusted mark stays in the model, and no paid work or fetch runs on an item that carries it ([№H12](DECISIONS.md#H12)).

Details: [Enrichment.md](Enrichment.md), [Research.md](Research.md), [Models.md](Models.md).

## Subsystems: the MVP slice of each

The 15 subsystems parf approved ([№D23](DECISIONS.md#D23)), plus three added by parf's instructions for the MVP: **Connectors** ([№D4](DECISIONS.md#D4)), **Secrets** ([№D8](DECISIONS.md#D8)) and the **AI Research Assistant** ([№D30](DECISIONS.md#D30)). Four were renamed by [№D34](DECISIONS.md#D34). Every page has the same sections: purpose, MVP slice, already have, data (needs, defines, settings, secret names), interfaces, depends on, not in MVP.

| # | Subsystem | MVP slice |
|---|---|---|
| 1 | [Core](Core.md) | one item model for every connector, six item kinds, a few events, one settings model |
| 2 | [Storage](Storage.md) | one database in `~/var/memex/` ([№D11](DECISIONS.md#D11), [№Q102](RESOLVED.md#Q102)) behind one data-access layer and one read function; append-only originals; engine decided from [№M0](TODO.md#M0) |
| 3 | [Ingest](Ingest.md) | one model-free path, entered only through sources: size cap, secret scan, source key, store with original and first jobs |
| + | [Connectors](Connectors.md) | five connectors (mail, chat, folder, link, note) and an internal one for research; the contract drawn from the first two; guarded fetching |
| 4 | [Enrichment](Enrichment.md) (was Pipelines) | the worker and job queue, six enrichers in their simplest form, guarded re-runs, a golden set |
| + | [AI Research Assistant](Research.md) | pre-classification with Jev; research runs that start only on a command or a confirmation; link-based research with a cited report |
| 5 | [Models](Models.md) (was AI) | one door to models through `#ai`, usage record, daily limit with reserve and settle, the "external models allowed" check, validated outputs |
| 6 | [Search](Search.md) | full text first, then hybrid with rank fusion, filters, "similar"; evidence, not written answers; measured |
| 7 | [Access](Access.md) | owner and visibility on every item and the filter in the read function from the first step; principals, scopes and tokens as the surfaces arrive |
| 8 | [API](Api.md) | one set of operations for every surface; admin operations need the admin token |
| 9 | [Bus](Bus.md) | memex as the agent `#memex@<host>`: a surface that mirrors the API, and the transport for connectors and models |
| 10 | [MCP](Mcp.md) | five tools: add, research, search, get, status |
| 11 | [CLI](Cli.md) | the memex command: add and search first, then sources, confirm, purge, usage, status, trace |
| 12 | [Web](Web.md) | seven screens: Feed, Search, Item, Add, To confirm, Sources, Status; a session even locally |
| 13 | [Syndication](Syndication.md) (was Feeds) | one private syndication feed of the newest items |
| 14 | [Desktop](Desktop.md) (was Apps) | desktop capture for a keyboard shortcut; no window, no extension |
| 15 | [Ops](Ops.md) | install on this host, settings file, database-native backup with a restore check, status, trace, audit log |
| + | [Secrets](Secrets.md) | inventory of what exists, who holds it and where; "name, never value" with a mechanism behind it; exclude list, secret scan with quarantine, purge; proof by canary |

What is kept, where and by whom, across all of them: [Data.md](Data.md).

## What is out of the MVP

Kept as product scope in [FUTURE.md](FUTURE.md), by subsystem; each page's "Not in MVP" section links to its FUTURE page:

- More upstreams through Agent Bus agents: Google Drive, JMAP, instant import from the CLI. (Running without Agent Bus is no longer a goal: superseded by [№D37](DECISIONS.md#D37); the older items are kept in FUTURE under a superseded note.)
- Other upstreams: trackers, SQL, RSS, a spider, codebases.
- Turning items or reports into wiki pages ([№H7](DECISIONS.md#H7)). The wiki keeps its own workflows; it is one of the folders memex reads.
- Written answers to questions, and the AI panel.
- The team surface: registration, sign-in, groups, the sharing levels in use. The model for them is in from the first step; the screens are not.
- Public syndication, the browser extension, the phone app.
- The npm package, macOS and the popup window: decided for the product, deferred for the MVP ([№H21](DECISIONS.md#H21), [№H22](DECISIONS.md#H22), [№H23](DECISIONS.md#H23)). Export, encryption of secrets and backups.
- An entities enricher (people, projects, organizations); local models.

## Questions that need an answer right now

None. [№Q102](RESOLVED.md#Q102) is answered: the database stays in `~/var/memex/` ([№D11](DECISIONS.md#D11)); the Agent Bus team is asked to make it writable for `#memex` only. After the AB expert review r1, §1 to §6 the Agent Bus questions were settled by the Agent Bus team (2026-12-01; [DECISIONS.md](DECISIONS.md#decided-by-the-agent-bus-team)): FileScan will deliver to an agent that confirms each change (ticket T-58, answers [№Q101](RESOLVED.md#Q101)); executor pools stay fixed, which is the gap with "on-demand" in [№D42](DECISIONS.md#D42); web search is for later ([№Q98](RESOLVED.md#Q98)). [№Q90](RESOLVED.md#Q90) is answered by fact: `#fetch` exists. Host configuration is asked of the Agent Bus team when a step needs it ([Bus.md](Bus.md#built-on-agent-bus)). With the walking skeleton ([№D33](DECISIONS.md#D33)) the two questions that would have blocked the start are decided from evidence:

- [№Q45](QUESTIONS.md#Q45), the database engine, and [№Q89](QUESTIONS.md#Q89), where model calls and vectors live: from what [№M0](TODO.md#M0) finds, confirmed by parf.
- [№Q88](RESOLVED.md#Q88), what a research run produces and who does the research, is needed before [№M9.2](DONE.md#M9.2) and is in "Tomorrow".

Everything else is sorted there into "Tomorrow" and "Later", with the hypothesis the plan runs on meanwhile ([№D6](DECISIONS.md#D6)).

## Files of this plan

| File | Contents |
|---|---|
| [README.md](README.md) | this page |
| [TODO.md](TODO.md) | the MVP outcomes [№M0](TODO.md#M0) to [№M23](TODO.md#M23) in walking-skeleton order, with acceptance |
| [QUESTIONS.md](QUESTIONS.md) | open questions by urgency; each older question either carried, moved to FUTURE by subsystem, or answered |
| [DECISIONS.md](DECISIONS.md) | parf's decisions with his words, what was not carried over as a decision, and the hypotheses |
| [Glossary.md](Glossary.md) | one word for one thing, and the proposed command, tool and screen names |
| [Data.md](Data.md) | what is kept, where, by whom |
| 18 subsystem pages | linked in the table above |
| [DONE.md](DONE.md) | finished outcomes with their result |
| [RESOLVED.md](RESOLVED.md) | answered question threads, kept whole |
| [FUTURE.md](FUTURE.md), [future/](future/) | everything after the MVP, one page per subsystem |
| [Deploy.md.dist](Deploy.md.dist) | template for the host-specific facts; real values in the git-ignored `Deploy.md` next to it |
| [reports/](reports/) | evidence: [the spike №M0](reports/m0-evidence-20261202.md.dist) |
| [scripts/](scripts/) | the throwaway scripts of the spike №M0 |

## Around this plan

- **Done outside this folder** by the coordinating session on 2026-12-01, in the owner's wiki: the legacy names were replaced by memex in the wiki's `AGENTS.md`, in the older plan's README, in the index and in wiki pages; answered brainstorm threads were kept as history.
- **Done** in the order parf set ([№D32](DECISIONS.md#D32), [№M21](DONE.md#M21)): the harvest of everything non-MVP from the older plans into FUTURE; a check that nothing was lost; then archiving the older plans in place. On 2026-12-02 the plan moved from the wiki into this repository ([№H17](DECISIONS.md#H17)).
- Further review rounds ([№D5](DECISIONS.md#D5)).
