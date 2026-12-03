# memex MVP: questions

Buckets, as parf asked ([№D6](DECISIONS.md#D6)): **Right now**, **Tomorrow**, **Later**. Since [№D33](DECISIONS.md#D33) there is a fourth place: questions that the evidence of the spike [№M0](TODO.md#M0) decides, where parf only confirms the result.

This plan holds what is built now ([№D32](DECISIONS.md#D32)). The older question threads №Q1 to №Q87 stay where they were asked, in the brainstorm of the owner's wiki (not in this repository), and keep their IDs. Here they are sorted three ways: still live for the MVP; **moved to FUTURE**, by subsystem; or answered by parf. New questions start at №Q88. Next free ID: **Q104**. Words as in [Glossary.md](Glossary.md); hypothesis IDs (№H…) and decisions (№D…) are in [DECISIONS.md](DECISIONS.md).

Answer on the page: pick an option, agree or cancel a `💡👾`, or add a `💬 👤parf` line.

## Right now

- ❓ Q103 Which scores must search reach, and what do the soak's thresholds say? <a id="Q103"></a>
  The golden set of №M18 now exists: 32 queries, each in other words than its page, with the page as the expected hit (kept with the owner's data, not in this repository: it names his pages). First run on the live database (2026-12-02, wiki folder plus mail and notes, 222 items): **recall@10 = 1.0, MRR = 0.884**, no misses. №M20 needs numeric thresholds agreed before its soak.
  > 💡👾 Search: recall@10 ≥ 0.90 and MRR ≥ 0.75, checked after every change of model, weights or thresholds (today's run leaves room for a weaker model). Soak (24 h): every test arrival (mail, chat message, changed file, link, research request) found by search within 15 minutes; 0 lost and 0 stored twice against the upstream counts; 0 jobs parked without a reason; spending ≤ the daily limit and no paid bulk without a confirmed estimate; the backup check passes; the canary check finds canaries only where Secrets.md allows.
  - ( ) 🌟 As suggested
  - ( ) Stricter: MRR ≥ 0.85
  - ( ) Other: say which

The answered threads of this bucket (№Q102, №Q101, №Q100) and №Q90 from "Tomorrow" are kept whole in [RESOLVED.md](RESOLVED.md).

## Decided from the evidence of M0

- ❓ Q45 Database: SQLite locally with PostgreSQL as an option, or require PostgreSQL?
  parf's idea to discuss: "require postgre - less debug, more goodies out of the box".
  - ( ) **PostgreSQL only, in two forms**: embedded PGlite (PostgreSQL compiled to WASM, an npm package, no server to install) for local use, a real PostgreSQL server for a team. One SQL dialect, one schema, one test matrix 🌟
  - ( ) require a real PostgreSQL server always (simplest code; but every local install needs a server) ⭐
  - ( ) SQLite locally, PostgreSQL remotely, behind the storage layer (two dialects to keep equal: full text, vectors, JSON, locking all differ)
  > 💬👾 What PostgreSQL gives out of the box for this project: `pgvector` for embeddings, built-in full-text search, `jsonb` for the `extra` column with indexes, row-level security for private / group / public items, `LISTEN / NOTIFY` for live updates to the UI. SQLite needs a separate answer for each. PGlite keeps "local-first" and "install with npm" true. To verify before deciding: PGlite's `pgvector` support and its limits on database size and concurrent access (one process).
  >
  > 💬👾 (2026-12-01, MVP plan) Carried here unchanged from functionality.md. [№M0](TODO.md#M0) tries the first option for real: vectors, full text and a job queue under concurrent use in the embedded engine. If it holds, the first option is taken; if not, the second. The result also decides whether memex writes its own worker ([№H42](DECISIONS.md#H42)).
- ❓ Q89 Where do model calls and vectors live in the MVP?
  Pre-classification is settled: Jev through `#ai` ([№D31](DECISIONS.md#D31)). This asks about the rest: titles, summaries, research text, embeddings and the vector index.
  - ( ) **Everything through `#ai`, vectors in the memex database**: `#ai` gives text and embeddings; memex holds no provider key; search and the visibility filter stay in one place 🌟
  - ( ) **Items pushed into `#rag` under a memex namespace**: embeddings, keyword index and topic labels come ready, as for the wiki today; memex stores no vectors, and search asks `#rag`. Acceptable only if that namespace can be closed to every caller but memex; otherwise it is ruled out for anything that is not public ⭐
  - ( ) **Own provider keys inside memex**: adds new secrets and a second way to spend money; its one advantage, working without Agent Bus, no longer counts after [№D37](DECISIONS.md#D37)
  > 💬👾 [№M0](TODO.md#M0) makes one embedding call through `#ai@<host>`. If it works, the first option is taken. Under every option, content leaves the host for a model provider only from sources where the admin allowed it ([№H34](DECISIONS.md#H34)).

## Tomorrow

### New

- ❓ Q99 Required classification and summary vs "external models allowed" per source
  parf: "required enrichments - classification and summary" (№D39). №H34 keeps mail, chat and folder items away from external models by default, so with that default they would never get the required enrichments. Private mail would go to OpenRouter's providers if the default flips. Needed before [№M5](TODO.md#M5) (first mail).
  > 💡👾 Allow external models by default for parf's own sources (he is the only user in the MVP), keep the per-source switch for sources holding other people's data, and show "required enrichment waiting" for any source where it is off. A local model for those sources is FUTURE.
  - ( ) external models allowed by default; per-source switch to turn off, with the waiting state 🌟
  - ( ) keep H34 (off for mail, chat, folders); required enrichments wait until the admin allows a source
  - ( ) required enrichments always run on external models; no per-source switch

- ❓ Q88 What does a research run produce, and who does the research?
  parf: "URL => research => ..." and "у нас многие ingest задачи будут проходить как research" ([№D30](DECISIONS.md#D30)). Today the same thing is done by hand in the wiki: the "Auto-summary" and "Research tickets" workflows in the wiki's `AGENTS.md` save a snapshot of each fetched page and write one page per subject with fixed sections and a list of sources.
  Needed before: [№M9.2](TODO.md#M9.2).
  - ( ) **Enrich only**: fetch the page, keep the original, run the usual enrichers. Research adds nothing of its own
  - ( ) **Report inside memex**: the research pipeline fetches the given page, or finds pages on the given topic, stores each as a reference item, and writes one report (what it is, why it may matter to the owner, key facts, limits, related items already stored, references). No wiki page 🌟
  - ( ) **Subject page inside memex**: as above, and the result is kept as one page per subject that later research updates instead of duplicating, as the wiki's entity pages do ⭐
  - ( ) **Passed to an agent session**: memex only recognises and tracks the request; an agent session does the research and writes into the wiki. If that session is the wiki session, this contradicts the older line "the wiki session stays wiki-only and is not the importer" ([DECISIONS.md](DECISIONS.md#not-carried-over))
  > 💡👾 The second option for the MVP, shaped so the third can grow out of it: the report records its subject, so a later run on the same subject can find it.
- ❓ Q91 Who creates and owns the folder connector agent, and who sets up a FileScan instance for a new folder?
  From the Agent Bus documentation: FileScan sends to a queue or to RAG only; one FileScan instance watches one directory, which the node owner lists for it. No queue is registered today. [№M0](TODO.md#M0) creates one and drains it.
  Needed before: [№M7](TODO.md#M7).
  > 💡👾 One delivery queue per memex agent, registered and owned by parf together with the agent record, admitting the FileScan instances. Adding a folder stays a two-step act in the MVP: parf sets up the FileScan instance with the required exclude list ([Secrets.md](Secrets.md)), then adds the source in memex. memex confirms a file change only after the item is stored.
  > 💬👾 (2026-12-01) After №D45 there are no queue records: read "delivery queue" above as the folder connector agent `#memex/folder.in`, registered by parf like `#memex/mail.in`. How FileScan delivers to it is №Q101.
- ❓ Q92 Which upstreams are connected first?
  [№D33](DECISIONS.md#D33) names the wiki folder as the first source and mail as the second. This asks for the rest and confirms the two.
  Needed before: [№M7](TODO.md#M7), [№M5](TODO.md#M5), [№M6](TODO.md#M6).
  - [ ] the wiki directory through the existing `#filescan/memex` (a second subscriber next to the RAG one; its exclude list already keeps the wiki's secrets directory, its raw sources and its log out) 🌟
  - [ ] the mdhouse directory through the existing `#filescan/mdhouse`
  - [ ] mailbox `<mailbox>`, its own folder on `#imap/<account>` 🌟
  - [ ] another mailbox with a filter (one of the other `#imap/<account>` agents)
  - [ ] one Telegram chat on `#telegram/<owner>` 🌟
  - [ ] one Slack channel on `#slack`
- ❓ Q95 Where does a connector keep a credential of its own, when it has one?
  In the MVP no connector has one ([№H3](DECISIONS.md#H3)); the first connector that talks to an upstream directly will.
  Needed before: the first direct connector ([future/Connectors.md](future/Connectors.md)); the rule is written in [№M3](TODO.md#M3).
  - ( ) an environment file per installation in the owner's per-user secrets directory (the place is in Deploy.md), as parf's other tools do; source settings name the variable, never the value 🌟
  - ( ) the Secret of the memex bus record
  - ( ) encrypted in the memex database, entered once on the Sources screen and never shown again ⭐
- ❓ Q96 Which labels does pre-classification use, what is the research marker, and who fetches a link found inside a mail or message?
  Jev is settled ([№D31](DECISIONS.md#D31)); the label set and its instructions are settings. A label never starts a research run by itself ([№H25](DECISIONS.md#H25)): it gives the route, and for research only a suggestion.
  The **research marker** is the sign by which a mail or message counts as a research command, on a source that accepts research requests; the connector finds it without any model.
  A step nobody owns yet: a mail or message that is only a link arrives through the mail or chat connector, not the link connector. Something must notice the link and have the page fetched.
  Needed before: [№M9.1](TODO.md#M9.1).
  > 💡👾 Three routes, so three label groups to start: **content**, **research-suggested** (with the kind: on a link, or on a topic or question), **ignore**. Marker: a message that begins with the word "research" followed by a colon, set per source. Links inside messages: the AI Research Assistant asks the link connector to fetch the address into an item, only for trusted items from sources that allow external models, and only when the message carries the marker or the owner asks; a link in ordinary content stays a link and is not fetched.
- ❓ Q97 Who may start research, and what may one run cost?
  A research request costs fetches and model calls, and a public mailbox can receive one from anybody.
  Needed before: [№M9.1](TODO.md#M9.1), [№M9.2](TODO.md#M9.2).
  > 💡👾 The admin, by an add marked as research; the item's owner, by confirming a suggestion; a principal the admin gave the right to (for example desktop capture); and anyone a source delivers from (№D49), by a message carrying the research marker, on a source that accepts research requests (off by default for folders) and allows external models. Anyone else's request becomes a research suggestion. One run has caps on references fetched, steps, elapsed time and money ([№H47](DECISIONS.md#H47)); reaching one stops the run and the report says so.
- ❓ Q98 Where do references for a bare research topic come from?
  For a link the reference is given. For "research X" something must find pages, and no web search service is known on this host: a fetch agent reads a page it is given and does not search. [№M0](TODO.md#M0) looks for a search provider reachable through the bus or through a model that can search.
  Needed before: [№M9.2](TODO.md#M9.2). Under [№H52](DECISIONS.md#H52) the answer also decides whether the bare-topic journey is in the MVP at all.
  > 💬👾 (2026-12-01) After [№D37](DECISIONS.md#D37) the suggestion is a reusable agent: the spike looks for a provider, and what it finds is wrapped as an Agent Bus agent, not called from inside memex.
  > 💬👾 (2026-12-01) From the AB expert review r1, §1 and §2: Agent Bus has no web search agent, and whether an online (searching) model works through `#ai` is untested. The Agent Bus team (2026-12-01) put a web search agent (P3) at **later**, with provider and key as parf's decision. So: [№M0](TODO.md#M0) tries an online model through `#ai` first.
  - ( ) an online model through `#ai`, if the spike shows it works; bare topics stay in the MVP 🌟
  - ( ) a web search agent on Agent Bus (P3, later): parf picks the provider and the key; **web search as a reusable Agent Bus agent**, built on the provider the spike finds; memex calls it and any other agent can; bare topics stay in the MVP, with the fetch rule of [№H39](DECISIONS.md#H39) ([№H60](DECISIONS.md#H60))
  - ( ) a search provider called from inside memex
  - ( ) none is found: the MVP researches links only, plus what memex already holds; a bare topic is answered "no references, send links", and bare-topic research moves to FUTURE ⭐
  - ( ) bare topics are passed to an agent session that has web search of its own (the fourth option of №Q88, for this case only, with the same conflict noted there)

<a id="older-questions-needed-for-the-mvp"></a>
### Older questions needed for the MVP

The middle column is the hypothesis the plan runs on until parf answers. Each thread's options are copied in short form [below the table](#older-question-options); the full thread stays at the linked ID.

| ID | Question | Hypothesis until answered | Needed before |
|---|---|---|---|
| №Q4 | Agent Bus runner sandbox on? | On, as Agent Bus has it by default; where the data then lives is [№Q102](RESOLVED.md#Q102). The thread's "Python only" wording is obsolete (TypeScript, [№D15](DECISIONS.md#D15)) | [№M1](TODO.md#M1) |
| №Q6 | Attachments: where and how big? | Recorded (name, type, size, hash) inside the kept original, within the size cap; not extracted, not searched | [№M5](TODO.md#M5) |
| №Q7 | Keep the original raw message? | Yes, for every item | [№M2](TODO.md#M2) |
| №Q9 | Who creates the source subscriptions? | The connector, from its settings, each time it starts; it changes nothing when the subscription exists. Its right to do so on the upstream agent is given by parf once | [№M5](TODO.md#M5) |
| №Q10 | Which senders are trusted? | **Answered by parf** ([№D49](DECISIONS.md#D49)): "all incoming sources are responsible. not us, we are end guys". memex keeps no sender list; what a source delivers is trusted. The sender filter (accept-from) is the Agent Bus mail agent's part | [№M5](TODO.md#M5) |
| №Q11 | Email: require a passing DKIM / SPF result? | **Answered by parf: no** ([№D48](DECISIONS.md#D48)): "mail server is RESPONSIBLE for spam & SPF - not us". The accept-from list is a filter in the Agent Bus mail agent ([№D49](DECISIONS.md#D49)) | [№M5](TODO.md#M5) |
| №Q12 | Slack and Telegram: what feeds memex? | One dedicated chat or channel per source | [№M6](TODO.md#M6) |
| №Q14 | Who writes the wiki pages? | Nobody in the MVP: items stay in memex ([№H7](DECISIONS.md#H7)) | [№M9.2](TODO.md#M9.2), with №Q88 |
| №Q17 | Who may call the agent? | parf as owner and admin, plus the upstream agents that forward to it. Every other caller is a principal with its own scope, by default nothing private ([№H30](DECISIONS.md#H30)) | [№M12](TODO.md#M12) |
| №Q19 | How does the Agent Bus runner serve the checkout? | The package directory is a link to the checkout | [№M1](TODO.md#M1) |
| №Q20 | Use the field names of memex's original design (AI-K-DB, wiki page `ai-k-db`)? | Yes | [№M2](TODO.md#M2) |
| №Q26 | How do MCP clients reach it? | One local endpoint served by the memex process; the bus route stays "to verify" | [№M14](TODO.md#M14) |
| №Q30 | New web app, or mdhouse? | A small web surface inside the memex process ([№H14](DECISIONS.md#H14)) | [№M15](TODO.md#M15) |
| №Q37 | Which admin actions may an agent do alone? | Agents: add, and read within their own scope. Admin only, with an admin token no AI client gets: sources, trust lists, settings, re-runs, research confirmation, purge | [№M12](TODO.md#M12) |
| №Q38 | Who may open the web UI? | Local and Tailscale only, parf only, and still with a token or session ([№H33](DECISIONS.md#H33)) | [№M15](TODO.md#M15) |
| №Q39 | Shape of the storage abstraction layer? | An interface in code that owns all database access; follows №Q45, which [№M0](TODO.md#M0) decides | [№M2](TODO.md#M2) |
| №Q40 | How much of the team model is in the first version? | Owner and visibility on every item and the filter on every read; one user; no login screen ([№H8](DECISIONS.md#H8)) | [№M11](TODO.md#M11) |
| №Q46 | Does the layer stay if PostgreSQL only? | Yes, thin; follows №Q45, which [№M0](TODO.md#M0) decides | [№M2](TODO.md#M2) |
| №Q50 | Ranking: which signals, where computed? | Stored signals: recency, trust, duplicate and noise penalties, one importance level; weights are settings | [№M10](TODO.md#M10) |
| №Q52 | Duplicates: what happens to them? | Marked with a pointer to the original; nothing merged, nothing deleted | [№M10](TODO.md#M10) |
| №Q53 | Summaries: which model, when? | After the route is decided, for trusted items from sources that allow external models; the model is a setting | [№M10](TODO.md#M10) |
| №Q67 | Do search, related items and AI answers respect sharing? | Yes, always, before ranking and before anything reaches a model | [№M11](TODO.md#M11) |
| №Q73 | Categories: fixed list or free? | A short list in settings that the admin edits | [№M10](TODO.md#M10) |
| №Q74 | Where do source descriptions live? | Source settings live in the database, changed through the API ([№H9](DECISIONS.md#H9)) | [№M4](TODO.md#M4) |
| №Q76 | What does the Obsidian flavor read? | Front matter (title, tags, dates) and wikilinks as relations; nothing else | [№M7](TODO.md#M7) |
| №Q77 | A file deleted upstream? | The item is archived ([№H13](DECISIONS.md#H13)) | [№M7](TODO.md#M7) |
| №Q81 | How does the split show in the repository? | One repository, a directory per subsystem, a module per connector ([№H16](DECISIONS.md#H16)) | [№M1](TODO.md#M1) |
| №Q83 | Job queue in the database or separate? | In the database ([№H10](DECISIONS.md#H10)) | [№M22](TODO.md#M22) |
| №Q84 | One process or several? | One ([№H10](DECISIONS.md#H10)). Continues №Q27 | [№M1](TODO.md#M1) |
| №Q86 | How is a web page turned into an item? | Readable text as the body, the fetched original kept | [№M8](TODO.md#M8) |

<a id="older-question-options"></a>**The options of these threads**, copied in short form on 2026-12-02 so this page does not depend on the older files (which stay in the owner's wiki, not in this repository). 🌟 and ⭐ mark the agent's suggestions as written in the thread, never decisions; older names (wiki-inbox, ab-wiki, AI-K-DB) appear only inside quotes. №Q10 and №Q11 are answered (table above).

- **№Q4** sandbox on? "With it on, the agent can write only its own work folder and reach only the bus." Suggestions in turn: "On. Standard-library Python only (`sqlite3`, `email`, `json`), no outside network"; then the choice "sandbox off for this agent, or the work folder to be a place we accept as the data home"; then "sandbox **off** for this agent, because its data lives in `~/var/ab-wiki`" (withdrawn with that path; data home now №Q102).
- **№Q6** attachments: BLOBs in the database, capped per item ("say 25 MB, the IMAP agent's own limit") 🌟; files in the work folder, path + sha256 in the table; metadata only, fetched from the source on demand.
- **№Q7** keep the original? Suggestion: "Yes, in a separate `raw` table (item id → raw bytes), so an adapter fix can re-parse old items."
- **№Q9** who creates subscriptions: the agent itself at start, from a sources list in its configuration ("idempotent, survives restarts") 🌟; parf or the wiki session by hand, once per source.
- **№Q12** what feeds memex from Slack and Telegram: one dedicated channel or chat per source ("e.g. Slack `#wiki`, a Telegram chat with the bot") 🌟; any message that starts with a marker such as `wiki:` in chosen channels ⭐; decide when those adapters are built.
- **№Q14** who writes wiki pages: the wiki session when one runs, draining new items at start and on request 🌟; a headless Claude run in the wiki's directory per item ("pages appear with no session open; costs usage per item") ⭐; a daily scheduled drain (bus schedule → headless run once a day).
- **№Q17** who may call the agent. Suggestion: "`@owner` plus the source agents that forward to it (`#imap/<account>@<host>` now; `#slack`, `#telegram/<owner>` later). `done` and `skip` need a `write` role; `list` / `get` are read."
- **№Q19** how the runner serves the checkout: the package directory in `agent.d` is a symlink to the checkout ("edit, `reload`, done; the runner docs allow a linked package directory") 🌟; the runner's `install … git <url> <full-commit>` ("pinned copy; every change needs a commit and `install --replace`") ⭐; a copy step (`make install`) from the checkout into `agent.d`.
- **№Q20** use the original design's field names? Suggestion: yes for the common columns (`type`, `channel`, `channel_args`, `source`, `source_uk`, `author`, `title`, `body`, `tags`, `status`, `document_md5`, `created`, `updated`, `sync_time`), keep `extra` JSON for the rest, leave AI fields, flags and relations out until something fills them, and keep a separate `wiki_state` (new / ingested / skipped). The thread's draft-to-original mapping table is carried in [future/Core.md](future/Core.md#core-12).
- **№Q26** how MCP clients reach it: through Agent Bus (the agent offers its tools on the bus `mcp` ask; "**to verify**" how a client then calls them); its own HTTP MCP endpoint next to the web server ("works for clients without the bus") ⭐; both, one tool table and two transports; stdio MCP launched per client, opening the database file directly.
- **№Q30** new web app or mdhouse: a small separate server for the items and admin, wiki pages stay in mdhouse, links both ways 🌟; add it to mdhouse (a new page type or a flow), no second server ⭐; a full standalone app that also renders wiki pages.
- **№Q37** admin actions an agent may do alone. Suggestion: "Agents: `poll`, `mark_done`, `skip_item`, `reprocess_item`. Owner only: add / remove a source, allowlists, `delete_item`, `backup` restore."
- **№Q38** who may open the web UI. Suggestions in turn: "Local and Tailscale only, parf as the single user; no public exposure"; then, after №Q21 (team first): "users and groups exist from the first version, with parf as the only user at the start; network exposure still local and Tailscale only."
- **№Q39** shape of the storage layer: a storage interface in code with pluggable backends 🌟; a storage **service**, one process owns the database and everything else calls it over bus or HTTP ⭐; plain SQL through a thin portability layer (same schema on SQLite, PostgreSQL, MySQL).
- **№Q40** how much of the team model: fields only (`user_id`, `group_id`, `private` on every item, one user, no login yet) ⭐; users and groups with login and per-item visibility (private / group / public) from the start 🌟; the full original design, plus per-channel ownership, audit and change history.
- **№Q46** does the layer stay if PostgreSQL only? Suggestion: "Yes, but thin: one data-access module that owns all SQL, so the rest of the code never writes queries. It no longer has to hide dialect differences."
- **№Q50** ranking signals. Suggestion: "One score per (item, query): text match + vector similarity + recency decay + votes + source trust − duplicate / resolved / spam penalties, computed in SQL so every client gets the same order. Weights in configuration, per channel."
- **№Q52** duplicates: exact duplicates merged automatically, near duplicates marked `duplicate_of` and shown for review 🌟; everything automatic; mark only, never merge.
- **№Q53** summaries: on ingest, a short `ai_title` + `ai_summary` per item, model configurable (local or API), only for items that passed the trust check 🌟; on demand only; for everything, including untrusted items.
- **№Q67** do results respect sharing? Suggestion: "Yes, always: retrieval is filtered by what the asking person or agent may see before ranking and before anything reaches a model, so an answer can never quote an item its reader could not open."
- **№Q73** categories: a category tree per team that the administrator edits, AI classifies into it and may propose new categories 🌟; free categories invented by AI; a fixed built-in list.
- **№Q74** where source descriptions live: a `memex.yaml` in the project being ingested plus sources added in the web UI stored in the database 🌟; only in the database, managed by CLI and web; only in files.
- **№Q76** what the Obsidian flavor reads (several may be ticked): YAML front matter → fields and tags 🌟; `[[wikilinks]]` and backlinks → relations both ways 🌟; `#tags` in the text 🌟; embedded files and images → attachments; folder path → category; Dataview fields, canvas files.
- **№Q77** a file deleted at the source: the item is archived ("kept, hidden from default search"), never silently deleted 🌟; deleted; nothing.
- **№Q81** the split in the repository: one repository, one package per subsystem (npm workspaces), published as one `memex` install 🌟; one package, one directory per subsystem ⭐; several repositories.
- **№Q83** job queue. Suggestion: "Inside the database (a jobs table with locking): nothing extra to install, survives restarts, visible in admin. A separate queue only if volume ever demands it."
- **№Q84** processes. Suggestion: "One `memex serve` process hosting api, web, mcp, the ingest schedulers and the pipeline workers, with a flag to run workers separately on a team server." Continues №Q27, whose options were: one program (collector + bus methods + MCP) with the web server as a second process on the same database 🌟; everything in one process; three separate services.
- **№Q86** web page to item: readable text extraction ("article body, title, author, date"), with the original HTML kept as raw 🌟; the whole page as Markdown; an external fetch service (Jina, Firecrawl, TinyFish) when plain fetching fails ("JavaScript pages, logins") ⭐.

## Later

No open question of its own in this bucket: what is not needed for the MVP is moved to FUTURE, below.

Two earlier entries were housekeeping, not questions for parf, and are now tasks: №Q93 (the Voyage key's catalog row disagrees with the agent listing) is a step of [№M3](TODO.md#M3); №Q94 (whether the plan moves into the public repository) is a note on [№M21](DONE.md#M21) and [№H17](DECISIONS.md#H17). Their IDs are not reused.

### Moved to FUTURE

Not needed for the MVP. Each stays open in its thread and is taken up in the FUTURE page of its subsystem ([future/](future/), same file names as here). Nothing is dropped.

| ID | Question | Moved to FUTURE, subsystem |
|---|---|---|
| №Q8 | Retention and backup | [Ops](future/Ops.md) |
| №Q13 | Confirm receipt to the sender | [Connectors](future/Connectors.md) |
| №Q15 | How the wiki side learns about new items | [Research](future/Research.md) |
| №Q16 | How wiki pages cite an item | [Research](future/Research.md) |
| №Q22 | How Linear and Asana reach memex | [Connectors](future/Connectors.md) |
| №Q23 | What the tracker connectors take | [Connectors](future/Connectors.md) |
| №Q24 | Trackers read-only or write-back | [Connectors](future/Connectors.md) |
| №Q25 | What else should feed it later | [Connectors](future/Connectors.md) |
| №Q29 | What counts as "knowledge" for retrieval | [Search](future/Search.md) |
| №Q31 | Reuse mdhouse panel code | [Web](future/Web.md) |
| №Q33 | Which agent answers the AI panel | [Web](future/Web.md) |
| №Q34 | Where panel history lives | [Web](future/Web.md) |
| №Q35 | Which one-click actions first | [Web](future/Web.md) |
| №Q36 | Capture from browser and phone | [Desktop](future/Desktop.md) |
| №Q42 | Which backends the layer must take later | [Storage](future/Storage.md) |
| №Q43 | First team users; is the wiki shared | [Access](future/Access.md) |
| №Q47 | What "instant import" covers | [Cli](future/Cli.md) |
| №Q48 | What codebase indexing indexes | [Connectors](future/Connectors.md) |
| №Q49 | Connectors direct or through Agent Bus (the MVP part is settled by [№D2](DECISIONS.md#D2)) | [Connectors](future/Connectors.md) |
| №Q54 | Feed kinds | [Syndication](future/Syndication.md) |
| №Q56 | Browser extension | [Desktop](future/Desktop.md) |
| №Q57 | Phone as an installable web app | [Desktop](future/Desktop.md) |
| №Q58 | Package name on npm | [Ops](future/Ops.md) |
| №Q59 | How the desktop popup is built | [Desktop](future/Desktop.md) |
| №Q61 | Windows | [Ops](future/Ops.md) |
| №Q62 | What can be shared | [Access](future/Access.md) |
| №Q63 | Roles on shared things | [Access](future/Access.md) |
| №Q64 | "People with a link" | [Access](future/Access.md) |
| №Q65 | "Public" and crawlers | [Access](future/Access.md) |
| №Q68 | How mdhouse access code is reused | [Access](future/Access.md) |
| №Q69 | Registration | [Access](future/Access.md) |
| №Q70 | Sign-in methods | [Access](future/Access.md) |
| №Q71 | The unit a grant applies to | [Access](future/Access.md) |
| №Q72 | Importance shared or personal | [Enrichment](future/Enrichment.md) |
| №Q75 | Files: one-off import or kept in sync (the MVP part is settled: FileScan keeps a folder in step) | [Connectors](future/Connectors.md) |
| №Q78 | SQL sources | [Connectors](future/Connectors.md) |
| №Q79 | Writing back to a source | [Connectors](future/Connectors.md) |
| №Q85 | Spider limits | [Connectors](future/Connectors.md) |
| №Q87 | Re-checking web sources | [Connectors](future/Connectors.md) |

## Answered

Only where parf's own answer or a later decision of his settles the question.

| ID | Answered by |
|---|---|
| №Q1 | parf: bus name ([№D10](DECISIONS.md#D10)) |
| №Q2 | parf: own repository; its path replaced by [№D11](DECISIONS.md#D11) |
| №Q3 | parf: one agent, one database ([№D12](DECISIONS.md#D12)) |
| №Q5 | parf: paths ([№D11](DECISIONS.md#D11)) |
| №Q18 | parf: name ([№D9](DECISIONS.md#D9)) |
| №Q21 | parf: team first ([№D13](DECISIONS.md#D13)) |
| №Q41 | parf: paths and bus name ([№D10](DECISIONS.md#D10), [№D11](DECISIONS.md#D11)) |
| №Q44 | parf: name kept ([№D9](DECISIONS.md#D9)) |
| №Q55 | parf: small popup ([№D29](DECISIONS.md#D29)) |
| №Q60 | parf: license ([№D19](DECISIONS.md#D19)) |
| №Q66 | parf: private by default ([№D21](DECISIONS.md#D21)) |
| №Q80 | parf: split approved ([№D23](DECISIONS.md#D23)) |
| №Q27 | continued as №Q84, which is in "Tomorrow" |
| №Q28 | later decision: parf approved an embeddings job ([№D23](DECISIONS.md#D23)); where vectors live is №Q89 |
| №Q32 | later decision: TypeScript ([№D15](DECISIONS.md#D15)) |
| №Q51 | later decision: related documents both ways, on arrival ([№D25](DECISIONS.md#D25), [№D23](DECISIONS.md#D23)) |
| №Q82 | later decision: "all our core systems" ([№D3](DECISIONS.md#D3)); every subsystem has an MVP slice |
