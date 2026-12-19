# memex MVP: decisions and hypotheses

Three kinds of statement, kept apart on purpose:

1. **Decisions** (📌, IDs D1…): a rule exists only where parf's own words or his recorded choice exist **and** it still fits the current direction. Each entry quotes him and says where the quote is recorded.
2. **Not carried over**: lines the older plans call decided that fail one of those two tests. Each is now a hypothesis or not followed.
3. **Hypotheses** (💡, IDs H1…): the agent's MVP assumptions, which let the plan proceed. A hypothesis is never a decision. They were numbered A1 to A38 before [№D35](#D35).

Plan: [README.md](README.md). Questions: [QUESTIONS.md](QUESTIONS.md). Words: [Glossary.md](Glossary.md).

This plan holds what is built now (№D32). The older plans (the older plan `Plans/memex/` and the brainstorm threads, removed from the owner's wiki on 2026-12-09; the owner keeps a backup) are cited below only as the place where a quote of parf is recorded. What is not MVP is in [FUTURE.md](FUTURE.md).

## Decisions

In numerical order. Where they come from:

- №D1 to №D8: parf's instruction for the MVP, kept verbatim [below](#parfs-mvp-instruction) (first recorded in the older plan's HANDOFF.md, section 1).
- №D9 to №D29: carried from the older plans because parf's words exist and still fit. <a id="decisions-about-the-product-parf-2026-12-01"></a>
- №D30 to №D36: said by parf on 2026-12-01 while this plan was written and relayed by the coordinating session; this file is the first place they are recorded.
- №D37: written by parf on the README page of this plan through mdhouse, 2026-12-01, relayed by the coordinating session.
- №D38: said by parf in the coordinating session, 2026-12-01.
- №D39 and №D40: written by parf on the README page through mdhouse, 2026-12-01.
- №D42 to №D49: said by parf in the coordinating session, 2026-12-01.
- Decisions of the Agent Bus team about Agent Bus itself are not parf's 📌 and have no D number; they are listed under [Decided by the Agent Bus team](#decided-by-the-agent-bus-team).
- №D41: said by parf in the coordinating session, 2026-12-01, after a test subscription of `#imap/<account>` to the AI planning session (deleted the same minute).
- №D50: chosen by parf in the Memex Web discussion on 2026-12-09.
- №D54 to №D56: said by parf on 2026-12-09, relayed by the CEO session.

<a id="parfs-mvp-instruction"></a>parf's instruction for the MVP, verbatim (2026-12-01, copied from the older plan's HANDOFF.md section 1):

```text
Пересобираем TODO / Questions

Пишем MVP

Plans/MVP

  - Ingest - email / messaging - from AB agents = EZ
           - dir trees (already have)
           - URL => research => ...
  - pipelines
  - all our core systems

Пишем план на каждую систему - см наши Plans для BIG projects
 в MVP не задаем лишних вопросов - делим на Need Answer Right Now; Tomorrow; ....

Важно - система универсальная - все ingest каналы идут со своими настройками (connectors) ~= сторонний модуль (даже если и под нашим git & API)

Вначале делаем High Level Plan - в детали не уходим - no code YET ; -
просим делать Fable; потом несколько round review

сделать документы по подсистемам -
  какие данные нужны

+ мы еще про secrets забыли !!! которые уже есть
```

- 📌 D1 The MVP is planned in `Plans/MVP`, one plan per system, modelled on the big-project plans
  "Пишем MVP … Plans/MVP"; "Пишем план на каждую систему - см наши Plans для BIG projects".
- 📌 D2 MVP ingest covers three channels
  "Ingest - email / messaging - from AB agents = EZ; dir trees (already have); URL => research => ...".
  Mail and messaging arrive from Agent Bus agents; folders (parf's "dir trees") use what already exists; a link leads to research.
- 📌 D3 The MVP contains pipelines and all core systems
  "pipelines"; "all our core systems". No subsystem is dropped; each is scoped down to an MVP slice.
- 📌 D4 Every ingest channel is a connector with its own settings
  "Важно - система универсальная - все ingest каналы идут со своими настройками (connectors) ~= сторонний модуль (даже если и под нашим git & API)".
  A connector is treated as a third-party module even when it lives in our repository and uses our API. One configured connector is a **source** ([Glossary.md](Glossary.md)).
- 📌 D5 High level first, no code yet
  "Вначале делаем High Level Plan - в детали не уходим - no code YET ; - просим делать Fable; потом несколько round review".
  This draft was written by Fable; review round 1 (three reviewers) is applied.
- 📌 D6 Questions are split by urgency
  "в MVP не задаем лишних вопросов - делим на Need Answer Right Now; Tomorrow; ....".
- 📌 D7 Each subsystem document says what data it needs
  "сделать документы по подсистемам - какие данные нужны".
- 📌 D8 Secrets are part of the plan, starting with the ones that already exist
  "+ мы еще про secrets забыли !!! которые уже есть".
- 📌 D9 Name: Memex Knowledge Base, short name memex
  "re name: memex - good" (№Q18); kept after the name check (№Q44). The full name is recorded, without a quote, in the older plan's README.md ("What it is, agreed with parf") and in the wiki's `log.md` entry "Full project name: Memex Knowledge Base" of 2026-12-01.
- 📌 D10 Agent Bus name is `#memex@<host>`
  "new one - #memex@host" (№Q1). On the owner's host: `#memex@<host>` (the host name is in Deploy.md).
- 📌 D11 Code in `~/src/memex/`, database data in `~/var/memex/`
  "we'll move our code to ~/src/memex (as others) / ~/var/memex/ << db data" (№Q5).
  Repeated 2026-12-02: "code should go to ~/src/memex  < git + incl web site" — all memex code, including the `memex.work` site (`site/`), lives in that git checkout; the M0 spike scripts were throwaway and stay outside it (later kept as plan scripts in `Plans/mvp/scripts/`, per the mdhouse plan rules).
  Conflict found by the AB expert Q&A r2, §2: inside the Agent Bus sandbox the only writable directory is the agent's own work directory, so `~/var/memex/` cannot be written as things stand. Kept as follows ([№Q102](RESOLVED.md#Q102)): the runner's `agents.json` disables the plain `memex` package and declares the instances `memex/core` (named `#memex@<host>`, `limits.disk` about 20G, a soft check) and `memex/triage`, `memex/enrich`, `memex/research`; the database lives in the runner work directory of `memex/core` (`<runner dir>/work/memex/core`), the only writable place in the sandbox and invisible to the executors; `~/var/memex` is a symlink pointing at it, for the CLI on the host and for backups, and stays the path people use. No new runner feature; the Agent Bus team applies the entry and reloads when M1 is deployed (2026-12-01).
- 📌 D12 One agent, one database, adapters inside; another instance is another clone
  "one agent with adapters inside and one database (recommended). - need another - clone again" (№Q3).
  Read together with №D4: the adapters are connectors, each a module with its own settings inside the one agent.
- 📌 D13 Team first, usable by one person
  "Not a personal! Team that can be used as Personal" (№Q21).
- 📌 D14 Agent Bus is a tool for memex, not its identity
  "Agent Bus для нас это tool (like mysql)" (№Q18). A tool, and a required one: see №D37.
- 📌 D15 TypeScript, installed with npm
  "install with npm (typescript)" (brainstorm functionality notes).
- 📌 D16 A tool for people and for AI
  "goal - Tool for People (GUI, CLI) and AI(deep integration - MCP, ...)" (brainstorm functionality notes).
- 📌 D17 Local-first, with a remote database supported out of the box
  "Local-first: but we'll support remote DB out of the box - just change sqlite to postgre (idea to discuss - require postgre - less debug, more goodies out of the box)".
  The engine itself is **not** decided: [№Q45](QUESTIONS.md#Q45).
- 📌 D18 Platforms: Linux and macOS
  "taget - linux/mac" (brainstorm functionality notes).
- 📌 D19 License: PolyForm Noncommercial 1.0.0
  "license - open source poliform ; free for non commercial use"; "Noncommercial" (№Q60).
- 📌 D20 Four sharing levels
  "Sharing - specific people - group - people with a link (link gdoc) - public" (brainstorm functionality notes).
- 📌 D21 Private by default
  "private by default;" (№Q66).
- 📌 D22 Users, registration and groups come from mdhouse
  "we'll taks user registration and groups ideas/implementation from mdhouse" (brainstorm functionality notes).
- 📌 D23 The subsystem split is approved; memex is an Agent Bus agent; several pipelines run in parallel
  "GOOD - create DOC + AB API - we are AB agent (and AB should have its own ingest ~= our usual API) + да pipelines у нас несколько и должны/могут идти паралельно - like AI summary, dedup, interlink, ranking, classification" (№Q80).
  parf's words name five pipelines, with "like". The approved split table (brainstorm thread `subsystems.md`, row "pipelines") lists seven jobs: summary, classification, entities, embeddings, duplicate detection, related items both ways, importance. So embedding and entities come from the table he approved, not from his sentence. Two changes since: connectors are no longer owned by ingest (№D4), and the AI Research Assistant is added (№D30). Since №D34 the subsystem is called Enrichment and its steps are enrichers.
- 📌 D24 Pipeline re-runs are guarded because they can be expensive
  "надо очень аккуратно - а то может быть дорого" (the older plan's Subsystems.md).
  Recorded secondhand: the quote stands in a page the agent wrote, not in a thread parf answered. The decision is the principle only. The mechanics (estimate, confirmation, limits) are design from that page and are MVP assumptions here (№H24).
- 📌 D25 The AI work on items: summary, duplicates, related documents both ways, ranking
  "summary generation; dups idenitification; related docs generation (both ways, new document cover old docs reindexing); ranking !!" (brainstorm functionality notes).
- 📌 D26 Feeds have fast filters, with read, unread and starred
  "Feeds with fast filters by Source / Category / Imporance / Read/Unread"; "make sure to add Read/Unread/Starred" (brainstorm web.md).
- 📌 D27 The web has simple configuration, including adding a new source
  "Web должен иметь простой config - возможнось добавить новый источник" (brainstorm web.md).
- 📌 D28 File systems, SQL, RSS, web pages and a spider are sources, described by a source description
  "ingest existintg filesystems like an obsidian vaults or just **.md from my project; - = source description; also import from existing sql (along with ID + timestamp)"; "RSS, и даже Web Page / Spider = тоже источники" (brainstorm functionality notes).
  In the MVP only folders and single links are built (№D2); the rest goes to [FUTURE.md](FUTURE.md).
- 📌 D29 The desktop app is a small popup, not a big application
  "yes - simple popup app - instant lookup / ingest command (not a big app)" (№Q55).
- 📌 D30 The MVP has an AI Research Assistant, with a research pipeline and pre-classification
  "у нас многие ingest задачи будут проходить как research / даже сейчас я скармливаю = сделай research про .... / = тк добавляем в README/TODO - Research Assistant (+ research pipeline / pre-classification)"; then the name: "AI Research Assistant".
  The agent's reading, not parf's words: pre-classification looks at each arrival and tells plain content from a research request and its kind; how a run is then started is №H25. "A link, then research" (№D2) is one case; a bare topic or question is another. Page: [Research.md](Research.md) (file name per №D34; the subsystem keeps parf's name).
- 📌 D31 Pre-classification uses Jev
  "use JEV for pre-classification"; "JEV - AI model, we have it in #ai agent".
  Already in use on this host: the wiki's setup record says "every upsert = 1 Voyage embed + 1 paid #ai "Jev" classification" for `#rag/wiki`. The agent's inference, not parf's words: since Jev is reached through `#ai`, memex needs no provider key for it. The label set is a setting; which labels mean what is [№Q96](QUESTIONS.md#Q96).
- 📌 D32 MVP is what is built now; the old plans are not removed; everything else is moved to FUTURE by subsystem; archiving comes only after that; the name is memex
  Four statements of parf, 2026-12-01:
  "update legacy naming/branding (ab-wiki/wiki)  - use new name: memex";
  "most of our legacy docs are really outdated now / incl QA and decisions";
  "MVP это то что делаем сейчас - нельзя все наши OLD убирать - потеряем много - надо сделать FUTURE - и туда перенести все идеи по подсистемам";
  "archive ONLY after this".
  The order that follows: (1) harvest everything non-MVP from the older plans into `Plans/FUTURE/`, one page per subsystem with the same file names as here; (2) verify that nothing was lost; (3) only then archive `Plans/memex/` and `Plans/brainstorm/`. Tracked as [№M21](DONE.md#M21).
  Naming: the product is always called memex; AI-K-DB is named only when citing memex's original design (wiki page `ai-k-db`). Outside `Plans/MVP/` the renaming was done by the coordinating session on 2026-12-01 (the wiki's `AGENTS.md`, `Plans/memex/README.md`, the index, wiki pages); answered brainstorm threads were kept as history.
- 📌 D33 MVP shape: all subsystems stay, built as a walking skeleton
  parf's choice among the offered options, 2026-12-01: "D3 + сквозной путь".
  №D3 holds: every subsystem has an MVP slice. The order in [TODO.md](TODO.md) is a path that works end to end from the first step and is widened step by step: evidence first ([№M0](TODO.md#M0)), then a skeleton (agent, one database, add a note, full-text search, one admin token), then the wiki folder, then paid enrichment behind the daily limit, then hybrid search with a golden set and a per-item trace, then mail as the second connector and only then the connector contract drawn from the two, then link and research, then the web, then the rest. [№Q45](QUESTIONS.md#Q45) and [№Q89](QUESTIONS.md#Q89) are decided from the evidence of [№M0](TODO.md#M0). Every "verified" statement cites its evidence or is marked "to verify in [№M0](TODO.md#M0)". The option text is the coordinating session's wording of the choice parf picked.
- 📌 D34 Renames
  Accepted by parf, 2026-12-01, as an answer to a multiple-choice question. AI becomes **Models** (`Models.md`). The AI Research Assistant keeps its name, parf's; its file and module are **Research** (`Research.md`). Pipelines become **Enrichment** (`Enrichment.md`), and its six steps are **enrichers**: summarize, categorize, embed, dedup, link, rank. Pre-classification has the code name **triage**; the documents keep parf's word. Feeds becomes **Syndication**; Apps becomes **Desktop**. The same in `Plans/FUTURE/`. The folder names `Plans/MVP` and `Plans/FUTURE` stay: they are parf's.
  Changed 2026-12-02: the plan moved into the repository and follows the mdhouse plans rules, at parf's word ("read it; use correct names & syntax"): `Plans/mvp/` (lowercase plan directory), `FUTURE.md` plus `future/`, standard files UPPERCASE, specs PascalCase (`Data.md`, `Glossary.md`).
- 📌 D35 One glossary, used everywhere
  Accepted by parf in full, 2026-12-01, the same way. The glossary is [Glossary.md](Glossary.md). It also sets: memex always in lower case; MVP assumptions are hypotheses with IDs H1, H2, … (so they cannot be mistaken for the old task IDs A.1 to F.6); tasks [№M9.1](TODO.md#M9.1) and [№M9.2](DONE.md#M9.2); the proposed command, tool and screen names.
- 📌 D36 Timelines: this is built by AI coding agents
  "сроки у тебя не AI coding"; "все что мы придумали - неск дней".
  Everything planned here is a few days of work, not weeks or months. The plan carries no durations per outcome. The spike [№M0](TODO.md#M0) is a matter of hours. The walking-skeleton order (№D33) matters for early feedback and for catching wrong hypotheses, not for the calendar.
- 📌 D37 Agent Bus is a required component; reusable components are built there
  "yes, Agent Bus is a required component, we'll use / we'll try to implement components there (when they can be reused)".
  Agent Bus is a required component of memex, in the product and not only in the MVP. The older rule "memex also works without Agent Bus" is superseded (see "Not carried over"). A component that others could reuse is built as an Agent Bus agent and called by memex, not built inside memex; which pieces are candidates is a hypothesis (№H60).
- 📌 D38 Link ingest is a research flow that ends in the generic ingest; fetch metadata is kept
  "URL ingest => research => Generic Data Ingest"; "make sure to keep date spidered, last-modified and etag headers (if any)".
  Agent's reading: a link is not stored as a bare fetched page. Adding a link starts research on it (who may start it is unchanged, №H25), and everything the run produces (the page, its references, the report) enters memex through the same generic ingest path as any other data (the internal research source, №H27). Every fetched page keeps the time it was fetched, and the `Last-Modified` and `ETag` response headers when the server sent them; a later fetch of the same address sends them back as a conditional request, so an unchanged page is not downloaded or paid for again.
- 📌 D39 Classification and summary are required enrichments
  "required enrichments - classification and summary".
  Every item that is enriched at all gets a category with tags (categorize) and a title with summary (summarize); they are not optional per source. The other enrichers (embed, dedup, link, rank) stay as planned. How this meets №H34 (external models per source) is open: №Q99.
- 📌 D40 One cheap, fast 64-bit hash of the source data in the general ingest, used everywhere; obvious duplicates are skipped
  "add to general ingest pipeline - MD5 (or better fast hash) (source-data) xx3? - suggest best known - and use everywhere; - we do not need expensive crypto one; - just best cheap & fast 64 bit hash"; "this way we can skip obvious duplicates".
  Agent's suggestion, accepted as the reading until parf says otherwise: **XXH3-64** (xxHash family). It is the best-known fast non-cryptographic 64-bit hash, much faster than MD5, with libraries for every language memex may use. It is the content hash of originals, of chunks and of model inputs (the "input hash" of №H50). A match of hash and size skips the arrival as an obvious duplicate (Ingest step 5); near copies are still the dedup enricher's job. At memex's scale (millions of items) a chance 64-bit collision is around one in ten million or rarer, and requiring the size to match too makes it smaller still. Exception: access tokens are stored with a cryptographic hash, because there the hash is a security control, not a duplicate check. FileScan's own SHA-256 stays a transport check only.
- 📌 D41 Upstream agents deliver to memex's own bus infrastructure, never to an AI chat session; the infrastructure is designed first
  "надо пересылать на наш нормальный agent, не на AI chat - мы должны продумать инфраструктуру".
  No subscription of an upstream agent (`#imap/*`, `#filescan/*`, `#slack`, `#telegram/*`) points at a Claude or other AI session, also not for a test. Deliveries go to memex's delivery infrastructure: №Q100, settled by №D45 as one connector agent per connector.
- 📌 D42 Speed comes from many parallel AI agents on Agent Bus, started on demand by the runner
  "для ускорения мы будем запускать (использовать) много паралельных AI (AB agents) - ab-runner умеет запускать много и on-demand".
  Parallel work (pre-classification, enrichers, research runs) is executed by Agent Bus agents, many at once, not by one memex process. How memex uses them: №H61. **Gap with "on-demand":** a pool the runner starts on demand gets no bus token, so it cannot call `#ai` or `#fetch` (AB expert review r1, §4), and the Agent Bus team decided not to change that (P2: no). The executors are therefore fixed pools whose size is changed by a reload.
- 📌 D43 One delivery target per connector, named `memex/<connector>.in` (the target became an agent by №D45)
  "memex/in/mail  (wiki тут уже не при чем)" (answer to №Q100), then: "names should be: memex/mail.in@host; memex/NAME@host - thats how AB wants them".
  All upstream agents of one connector deliver to one 📮 queue, which memex drains; the mailbox (here `<mailbox>`) is just one upstream of it. Every memex record on Agent Bus is named `memex/NAME@host`, following Agent Bus's `template/instance@realm` (one `/` only; a first try `memex/in/mail` with two was refused). The mail queue is `#memex/mail.in@<host>` (registered 2026-12-01, owner parf). Later: `memex/folder.in`, `memex/chat.in`.
- 📌 D45 No separate queues on Agent Bus: every agent is its own queue in and queue out
  "we do not need separate queues in AB / every AGENT = queue in / queueu out"; "make sure to delete old/unused ones".
  Upstream agents deliver to a memex **agent**, whose inbox is the buffer (it holds messages while no process runs; bounded, strict). The delivery target of each connector is a connector agent named by №D43's rule: `#memex/<connector>.in@host`. The first, `#memex/mail.in@<host>`, is registered (2026-12-01, owner parf, strict, bound 1000, ACL `@owner` + `#imap/<account>`), and `#imap/<account>` folder `wiki` is subscribed to it (created by parf). This replaces the 📮 queue of №D43; the interim queue records `memex/mail.in` and `memex.in.mail` were unregistered the same evening. Gap: FileScan delivers only to a queue or to RAG (`agent_contract_missing` for any other agent), so the folder connector needs an Agent Bus change: №Q101.
- 📌 D46 Every memex agent on Agent Bus carries the tag `memex` and is never Personal
  "когда создаешь новых агентов - делай tag \"memex\"".
  Applied to `#memex/mail.in@<host>` on 2026-12-01; every later memex record gets it at registration.
  Also: "не используй personal": memex records are never registered as Agent Bus Personal records (no `--personal`, no `personal` tag); memex is a team product (№D13).
- 📌 D44 Flow control is the bus buffers: send until the channel refuses; sizes are set, measured, then thought over again
  "У нас на AB - каналы с буферами - наш index process - мы не думая отправляем до тех пор пока принимает канал / размер buffer установим разумный - пусть fable подумает - снимем результаты и пусть еще подумает".
  Agent's reading: memex adds no flow-control logic of its own. Whoever sends work into an Agent Bus channel (a connector agent's inbox, an executor agent's inbox; no separate queue records, №D45) sends for as long as the channel accepts. A full channel with strict overflow refuses the send; the sender waits and tries again. That refusal is the backpressure. Buffer sizes are proposed now (№H62), measured in [№M0](TODO.md#M0) and on the skeleton, and proposed again from the numbers ([№M23](TODO.md#M23)).
- 📌 D47 Generic, reusable building blocks go to Agent Bus; what is specific to memex is memex's own agent and code
  "idea - generic stuff that can be reused (universal building blocks -> AB) / custom memex specific stuff - our own agent/code"; "where we should use AB and whats ours" (said in the coordinating session, 2026-12-01).
  The split principle behind №D37. The table of what is Agent Bus and what is memex is in [Bus.md](Bus.md#built-on-agent-bus), taken from the AB expert review r1, §2.
- 📌 D48 Mail is trusted by its sender's domain; spam and SPF are the mail server's job, not memex's
  "пока не заботься об этом - сделай support accept-from: *@domain / mail server is RESPONSIBLE for spam & SPF - not us / если почта дошла от domain значит надо".
  The mail source has a setting **accept-from**: a list of patterns such as `*@domain`, and exact addresses. A mail whose From matches is trusted. memex checks no SPF, DKIM or DMARC and reads no authentication result: if the mail arrived from the domain, it is wanted. A forged From is therefore accepted by design. Supersedes №H31 and answers №Q11. Amended by №D49: the accept-from filter is the upstream agent's part, not memex's.
- 📌 D49 Every incoming source is responsible for what it delivers; memex is the end consumer. The sender filter belongs to Agent Bus
  "general rule - all incoming sources are responsible. not us, we are end guys / however tell AB that u want this feature - список шаблонов *@domain или точных адресов. - its HIS part".
  For every connector the upstream (the mail server, Slack, Telegram, FileScan) is responsible for who the sender really is and for spam. memex trusts what its upstream delivered: everything a source delivers is trusted for that source, and memex keeps no sender list of its own. The source's own settings still apply (research requests accepted, external models allowed). The accept-from filter of №D48, patterns such as `*@domain` and exact addresses, is implemented in the Agent Bus upstream agent, on the `#imap/*` subscription: requested from the Agent Bus team by the coordinating session and accepted by the Agent Bus team as ticket T-60 ([below](#decided-by-the-agent-bus-team)). Until it is live, the subscription's existing filter, a regular expression over the sender's address and the subject, approximates it.

- 📌 D50 Use Tabler for Memex Web <a id="D50"></a>
  “Tabler it is” (2026-12-09, in response to the [design system shortlist](reports/WebDesignSystems.md)). Tabler is the design system for the [Memex application in the browser](Web.md).

- 📌 D51 Research reads the web and what memex holds; the spider follows links the model picks <a id="D51"></a>
  Answers to [№Q88](RESOLVED.md#Q88), [№Q97](RESOLVED.md#Q97) and [№Q98](RESOLVED.md#Q98), 2026-12-09: "Report inside memex"; who may start research "as built"; "when URL - spider + personal AI knowledge, topic/text - web + personal", with "model picks links" for the spider and "top items' text" for personal knowledge.
  - **Output**: a report inside memex, references stored as items (№H6). Starting rights and caps stay as built (№H25, №H18, №H47).
  - **Link research**: read the named pages, then let the model pick which links found on those pages to read as well, within the run's reference cap. The model chooses only from the list of addresses extracted from the fetched pages and must quote one exactly; it never writes or edits an address. This amends №H39.
  - **Topic research**: web search through an online model on `#ai` (№H52: bare topics stay in the MVP).
  - **Personal knowledge, in both modes**: the text of the most relevant items the request's owner may see, found by memex search, is given to the model as cited references (`memex:item/N`), not titles only.
  - **What still holds from №H39**: no address carries private text. The searching model gets the request, not private excerpts. Private excerpts join only in the step that writes the report, which cannot fetch.
- 📌 D52 Groups: admin shares, nothing implied <a id="D52"></a>
  parf, 2026-12-09, "all as recommended" on the five questions of the №M28 design. Only the admin shares and changes groups; a member cannot re-share. Sharing a research request does not share its runs, report or references: a report is shared on its own, and a run shows only the report and references the caller may see. Sharing a report that cites items the group cannot see shows a warning first. Membership is per principal (an agent or token client can be in a group without seeing private items). A shared source covers its existing and future items, and unsharing it takes them all back.
- 📌 D53 Category weights: cut at 30%, nothing implied <a id="D53"></a>
  parf, 2026-12-09, through CEO, "as recommended" on the four questions of the №M30 design: when no category reaches 30% the list is empty and the item counts as uncategorized; an older item chosen by the model without stored scores gets weight 0.5; a person's choice is first at weight 1.0 and the model's other entries of 30% or more stay behind it; the model's probabilities are normalised over the known categories and cut at 30%, and not normalised again.

- 📌 D54 The team asks the owner about spending only above $5 an hour <a id="D54"></a>
  parf, 2026-12-09, through CEO (refining his earlier "don't ask for spends under $1" the same evening): the agents ask the owner to confirm a spend only when its expected rate is above $5 an hour; below that they go ahead. This is a rule for the team, not for the product: memex's own confirm rules (the daily limit, the one-click limit for a run) stay as built until parf changes their defaults.
- 📌 D55 Bulk categorizing packs 20 items into one call <a id="D55"></a>
  parf, 2026-12-09, through CEO, after the packing spike (CEO ran it: 215 items, $0.17; single calls about 30 items a second at concurrency 8 with 99% agreement between runs; packing 20 items a call about 225 items a second at $0.063 per 1000 items, with 93.5–94.9% agreement): "93%+ is good". Bulk runs (re-categorize, review of chosen items, backfills, large imports) pack 20 items into one call, 8 calls at a time, both settings; an item whose packed answer is missing or malformed is asked again alone; the estimate uses the packed cost; the stored instruction id says the answer was packed, so a later check can find those items. A single new item is still triaged with one call of its own. This replaces the spike's 95% bar.

- 📌 D56 Two tiers of tests: smoke on every change, major before a release <a id="D56"></a>
  parf, 2026-12-09, through CEO, after three full test runs at once loaded the host: the tests are split in two. **Smoke** (`bun run test:smoke`) is one or two tests per subsystem proving it starts and its main path works, under 20 seconds and ideally under 10; it runs on every merge and before each deploy. **Major** (`bun run test:major`) is everything else, simplified; it runs only before an NPM publish, or when the CTO chooses to for a risky change. Workers and reviewers run smoke plus the tests of the files they changed. Only one full run at a time on the host, behind a shared lock. Test files are independent and run in parallel (about 4 at once); each uses its own in-memory PGlite, loaded from a schema built once per run; no test databases on disk, no Postgres server, no containers. This replaces "the full suite at every merge".

- 📌 D57 A bus agent may do only what an explicit grant allows <a id="D57"></a>
  parf, 2026-12-10, through CEO, choosing option A of W1's proposal: "you always need an ACL". An Agent Bus sender with no grant in memex may do nothing: no add, link or research, and it sees nothing. The owner grants a named agent its rights with `memex agent grant '<name>' group:<g>[,<g>…] [--add] [--research]`, revokes them with `memex agent revoke '<name>'` and lists them with `memex agents` and on the Users page under "Bus agents". Reading comes only through groups (№M28); there is no "read everything" grant. A grant never makes an agent an admin. A granted agent may use vector search, and its model use counts under the daily limit and is shown per principal. Grants, revocations and refused requests are written to the audit. Before this ships, every agent that uses memex today without a grant (the bus allow list and the recent senders in the audit) is listed for parf and given the grant it needs in the same release, so nothing stops working. Home: [Access.md](Access.md).
- 📌 D58 IDEAs get a place in the web interface, like tags but with no time limit <a id="D58"></a>
  parf, 2026-12-16, through CEO: "add ideas to our web interface - same idea as with tags = BUT allow unlimited timeframe". Then: "Для ideas - те же + more time frames up to unlim" (the same periods as tags, and longer ones up to no limit). Also that day: IDEAs are "presented as suggestions; checkboxes; once finalized they became (topic/category alike)", and "allow to add idea manually". What an IDEA is: [future/Idea.md](future/Idea.md). The work: [№M36](TODO.md#M36). Finding IDEAs automatically waited for a trial list worth it; on the fifth trial parf said "i like what i see now", so it follows as [№M37](TODO.md#M37) (💡 CEO).
- 📌 D59 The short name is `mmx`; the product stays memex <a id="D59"></a>
  parf, 2026-12-16, through CEO. The command is `mmx`, and `memex` stays a working alias. The MCP server is `mmx` with the tools mmx_add, mmx_research, mmx_search, mmx_get and mmx_status; calls to the old `memex_*` names still work but are not listed. New access tokens start with `mmx_`; tokens with `mx_` stay valid, and both are masked. The own CSS and JavaScript prefix is `mmx-`. The bus names `#memex*`, the settings `MEMEX_*` and the cookies keep their names. Short forms, in the command only: `mmx r …` is research, `mmx <http(s) address>` is research of that page, `mmx s …` is search, and a quoted first argument with a space in it is a research topic, also when it begins with the name of a command. An unknown word is an error with a hint and never starts paid research. `mmx link <address>` keeps a page without research. When a search ran on words only, the command says so and why. Details: [Cli.md](Cli.md), [Mcp.md](Mcp.md).
- 📌 D60 A Rewrite action makes a clean English copy of an item and archives the original <a id="D60"></a>
  parf, 2026-12-17, through CEO, on item 454: "add button - rewrite (idea improve text - fix formattings, remove junk, ...) move main ideas to the top". Then: "its OK to add known facts" (marked, see the outcome), "by default translate to english (configure language in settings)", the length choice "very-short / shorter / same-size(default) / elaborate" with a text box for extra instructions, "original gets archived, link to original preserved in new doc", "and research should also translate to User language; user can enter up to 3 languages (not to translate)", "first one = preferred", and agreement with the CEO's eight additions (original kept, with undo, a check for invented facts, the estimate first, summary and categories run again, the length choice, stale on change, no noise, automatic rewrite only later). The work: [№M38](TODO.md#M38).
- 📌 D61 A research request is not a document; its report takes its place <a id="D61"></a>
  parf, 2026-12-17, through CEO, on item 319: "original research query should be archived; new document should take its place - keep link to original", then "this research tasks are not a real documents - they have 0-value to end users". A request is kept archived only as the record of what was asked; it is never enriched, counted or shown as a document; its report stands in its place and the two link to each other. The work: [№M39](TODO.md#M39).
- 📌 D62 memex replies in the chat a message came from <a id="D62"></a>
  parf, 2026-12-17, through CEO: "for messages coming from TG & Slack - you should reply when added / research complete; provide link to final doc; right now - i see no feedback". memex answers the message itself in Telegram or Slack when it is saved and when its research ends, with the link to the final document. The work: [№M40](TODO.md#M40).
- 📌 D63 Search leaves out what the viewer downvoted or archived, and counts it <a id="D63"></a>
  parf, 2026-12-17, through CEO: "by default we should just report "2 downvoted", "2 archived", and mark starred or upvoted ones". The work: [№M41](TODO.md#M41).
- 📌 D64 Research is standard by default and deep on request; the daily limit is $5 <a id="D64"></a>
  parf, 2026-12-17, through CEO, after "research is still just a web page - not a real research": "standard by default, deep on request, raise limit to $5". Standard is about $0.05 to $0.15 a run with about 10 references and a stronger writer; deep is about $0.30 to $1.00 with 15 to 25 references. A fetched page is not kept: a reference is only its address, title, time and the quoted passages (parf: "do not keep junk in DB"); stored reference pages are reduced to that once. The daily limit was raised from $1 to $5 by the CEO that evening. The work: [№M42](TODO.md#M42).
- 📌 D65 Only documents are indexed and enriched; junk and requests carry a flag <a id="D65"></a>
  parf, 2026-12-17, through CEO: research requests and junk notes must be told apart from documents and "mark all these junk records with a flag that they must not go to context indexing". One `indexable` flag with a reason (request, junk, manual) gates embeddings, AI enrichment, search, related items and counts; a free check flags obvious junk before any paid call; research reports stay documents. The work: [№M43](TODO.md#M43).
- 📌 D66 Two vector sets per item: body chunks and a digest of title, summary, tags and IDEAs <a id="D66"></a>
  parf, 2026-12-17, through CEO: "two sets of vectors per item … the second is the most important, it is the quintessence". Besides `title + body` chunks, each summarized item gets one digest vector from its title, summary, tags and the names of its accepted IDEAs (parf: IDEAs are "an additional factor of the quintessence"); search and related items weight the digest higher, with the weight chosen on the golden search set. Categories are not in the digest (CEO; parf agreed). The work: [№M44](TODO.md#M44).
- 📌 D67 Chats take commands: search, ask, note, replies to memex, status, help <a id="D67"></a>
  parf, 2026-12-17, through CEO: "any short message is a research task"; "/^search|find/i … pass through AI, then our search, and give the results back"; the rest of the command set was proposed by the CEO. A command is answered and never stored; search and ask answer in the owner's own chat only in the first version. The work: [№M45](TODO.md#M45).
- 📌 D68 What memex did not understand goes to research, whose AI decides what it is <a id="D68"></a>
  parf, 2026-12-17, through CEO, after memex asked "What is it?" about "research: Orca …": "everything we did not understand is research", then "there let the AI itself decide: a document or something else". An unsure triage from any source sends the item to the research executor; its planning model decides document, research request or junk, and only a request is researched. memex stops asking. The work: [№M43](TODO.md#M43).
- 📌 D69 A fetched page is kept as its main content in Markdown, cut out by AI <a id="D69"></a>
  parf, 2026-12-17, through CEO, on item 465: "extract only the main document part and present it as md; never save temp results like this". Every fetched page goes through a free main-part pick and one cheap extraction call that keeps the page's own words; the raw page is only the original. Research references are never stored (№D64). `#fetch` is asked for a main-content option. The work: [№M46](TODO.md#M46).
- 📌 D70 Keyword search knows word forms and weights the digest fields above the body <a id="D70"></a>
  parf, 2026-12-18, through CEO: "morphology, absolutely"; "different weights: the digest's are higher". The keyword index stems with the languages in use (English and Russian by default, plus exact words), and title, AI title, summary and tags weigh more than the body. The work: [№M47](TODO.md#M47).
- 📌 D71 A source can fix the category of everything it brings <a id="D71"></a>
  parf, 2026-12-18, through CEO: "/app/realty must all go into the category real estate". A source setting `categories` (and path rules for folders) puts every item of the source into the given categories, created if missing; fixed by default, the model's categories not added (CEO); a person's pick still wins. The work: [№M48](TODO.md#M48).
- 📌 D72 The web page registers memex's actions as WebMCP tools <a id="D72"></a>
  parf, 2026-12-18, through CEO: yes to WebMCP tools in memex's web page (search, ask, show, save, research, rewrite) as thin wrappers over the API in the user's session; paid ones only after their estimate; behind a feature check, since WebMCP is still an origin trial. The work: [№M49](TODO.md#M49).
- 📌 D73 The item page gets an AI panel: `#ai` answers, history in a `chat` table <a id="D73"></a>
  parf, 2026-12-18, through CEO: yes to a "work with document" button on the item page. Settles №Q33: the panel calls `#ai` directly with the item as context, no agent session. Settles №Q34: history lives in a `chat` table in memex's database, one thread per item. The work: [№M50](TODO.md#M50).
  Added the same day: parf, "I asked for buttons improve: [much smaller] / [make smaller] / [elaborate] + add [rewrite] => show textarea, here user can add his ideas how". These are the №M38 rewrite lengths and its instruction box, now as visible buttons on the item page (in the №M50 panel), each with its estimate and one confirm.
- 📌 D74 Single-item AI actions run at once; only mass work shows a cost and asks <a id="D74"></a>
  parf, 2026-12-18: "about prices: don't focus on them; all AI actions are paid; unless it is a mass reindex, no one cares about cents". So an action on one item or one request (rewrite and its buttons, Add ToC, the item chat, summarize, research of a standard depth) runs on the click with no estimate screen and no confirm step; the cost is recorded and visible in the item's trace and the daily spend, not put in front of the user. A count, a cost and `--yes`/Confirm stay for mass work over many items (reindex, backfills, enrich-missing, re-categorize, rename, imports and a large catch-up). The daily limit stays as the guard. Narrows the "estimate first" parts of №M38, №M49 and №M50.
- 📌 D75 memex follows the mdhouse UI/UX principles everywhere <a id="D75"></a>
  parf, 2026-12-18, through #md/ceo and CEO: mdhouse's UI/UX principles are mandatory in memex for every new or changed element, in build and in review ([docs/ui-ux.md](../../docs/ui-ux.md), linked from the team's common rules and the review rules), and the current interface is brought in line screen by screen, each batch reviewed by #mmx/astra at high effort. The work: [№M51](TODO.md#M51).
- 📌 D76 No junk tags <a id="D76"></a>
  parf, 2026-12-18: "most important — no junk tags". A tag must tell items apart: no generic tags, no folder paths, no synonyms of a tag the item has, one language (English) and one form; existing junk is cleaned by a mass pass. The work: [№M52](TODO.md#M52).
  Boundary (CEO, 2026-12-19, from the M52 review): a compound term written with a slash (`ci/cd`) is joined (`ci-cd`); a file or folder path (`fs/favorites`) is dropped. Dotted tech names (`node.js`) are kept; only document, data and config file endings count as file names.
- 📌 D77 One document, one subject <a id="D77"></a>
  parf, 2026-12-18: "I very much do not want to mix meanings in documents; a doc about two different products is a messy signal." A document memex writes (a research report, a rewrite, an IDEA summary) covers one subject. When a request turns out to name several things, memex splits: 2–3 are researched separately and linked from a fork note, 4–5 are put to the owner as a choice with short summaries, 6 or more make memex ask him to narrow it. The work: [№M53](TODO.md#M53).

## Decided by the Agent Bus team

Decisions about Agent Bus itself, made by its scope owner, not by parf and not 📌. Source for all: the Agent Bus team, 2026-12-01, answering the proposals of the AB expert review r1. The full record, with request routes, tickets and commits, is in the git-ignored `Deploy.md` ([template](Deploy.md.dist)).

- **P1, yes.** FileScan will deliver to an agent that confirms each change. Ticket T-58. The folder connector is planned on it, with no queue record as an exception; [№M7](TODO.md#M7) depends on T-58. Answers [№Q101](RESOLVED.md#Q101). **Landed**: `sub add <agent> … confirms`; only an `{"status":"ok"}` reply confirms a change, 30 s wait, retries oldest first every 60 s, never gives up (docs/agents/filescan.md). Live with the 2026-12-02 deploy; memex's first folder run is its live check.
- **P2, no.** No bus token for runner pools. Executors are agents that serve themselves, with a fixed number of processes sharing one inbox (№H61); the number is tuned by a reload.
- **P4, accepted in principle.** Ticket T-59; impact audit first, code after. "allow" will grant only sending, and reading an agent's inbox will be limited to the agent, its Owner and its Maintainers. Until it lands the plan uses today's rule: every name on an agent's allow list can also read that agent's inbox. **Landed**: an agent's inbox is read only by the agent, its Owner and Maintainers; allow = send only. Effective after the daemon redeploy on 2026-12-02; the least-privilege table above works from then.
- **accept-from, accepted.** Ticket T-60, asked for after parf's №D49. `#imap/*` subscriptions get a sender allow-list: several patterns per subscription, `*@domain` and exact `user@domain`, Form settled by the Agent Bus team: `sub add <target> from=a@x.com,*@y.org [/regex/]` (the same `from=` as `#slack`), up to 20 patterns, matched case-folded against the From header only, which must hold exactly one address, and ANDed with the optional regex; mail that matches none is not forwarded and shows as a separate `rejected` count in `sub list` (not as dropped, so spam raises no warning). Live on all `#imap` instances since 2026-12-01 21:58. For the first mailbox parf set the list to `*` ("2 = *", 2026-12-01): every sender is accepted, so that subscription needs no `from=` and stays as it is until `#memex` re-creates it as its own (№H63). The same for `#slack` and `#telegram` later, as a separate ticket when memex needs it. [№M5](TODO.md#M5) uses T-60, with the subscription's regular-expression filter as a stopgap until it is live.
- **P3, later.** A web search agent; its provider and key are parf's decision. [№M0](TODO.md#M0) tries an online model through `#ai` first. [№Q98](RESOLVED.md#Q98) stays open.
- **Host configuration** (enable `#fetch`, the size of the `#ai` pool, narrowing access lists, `#memex` as Maintainer): when it is needed, memex asks the Agent Bus team with the exact record names and sizes, and the Agent Bus team carries it out. Not a question for parf.

## Not carried over

Lines the older plans list as decided. No quote of parf was found for them, or they no longer fit; none is a 📌. The text stays in the older plans; nothing is deleted.

Kept as hypotheses:

- A dedicated agent kept alive by the Agent Bus runner (№H1).
- "The wiki session stays wiki-only and is not the importer" (the older plan's README.md, "Decided"). Kept. Note the conflict: the fourth option of [№Q88](RESOLVED.md#Q88) and the third option of [№Q98](RESOLVED.md#Q98) would give research work to an agent session; if that session were the wiki session, this line would have to go.
- Items live in a database, in one common item model for every connector ([Core.md](Core.md)).
- All database access behind one data-access layer ([Storage.md](Storage.md)); the engine is open ([№Q45](QUESTIONS.md#Q45)).

Superseded by a later decision of parf:

- "memex also works without Agent Bus" (the older spec: "the bus subsystem is optional at install time"): superseded by №D37. The items that described running without Agent Bus stay in [FUTURE.md](FUTURE.md), each under a superseded note; nothing is deleted.
- <a id="H31"></a>№H31, the agent's hypothesis "a mail sender is trusted only when the mail passed the server's authentication checks" (SPF, DKIM, DMARC): superseded by №D48 and №D49. The accept-from list is a filter in the Agent Bus mail agent; the mail server is responsible for spam and SPF. The ID is not reused.

Not followed in the MVP:

- "SQLite is the first backend": reopened by [№Q45](QUESTIONS.md#Q45).
- "Three main components" as the frame of the product: this plan uses the subsystem pages instead.
- "One checkout is one agent": the older plan's reading of parf's answer "separate agent; based on checkout location" (№Q2). His words are about where the agent's code lives; "one checkout is one agent" is the agent's reading and is not relied on here.
- The step in which a wiki session turns stored items into wiki pages (№H7): in FUTURE.
- Old table drafts, old paths and old names are not copied here.

## Hypotheses

<a id="mvp-assumptions-not-decisions"></a>Each line is the agent's MVP assumption. Work proceeds on it until parf answers the named question or says otherwise. Words as in [Glossary.md](Glossary.md).

### Scope and shape

- 💡 H1 The MVP runs on parf's host, which has Agent Bus, for one user
  Follows №D2 ("from AB agents", "already have"). One agent `#memex@<host>`, one database. That Agent Bus is required is now decided for the product (№D37), which also answers the direction of №Q49: through Agent Bus.
- 💡 H2 The plan is written engine-neutral until the database is chosen
  Only [Storage.md](Storage.md) touches the choice. Settled by the evidence of [№M0](TODO.md#M0): [№Q45](QUESTIONS.md#Q45).
- 💡 H7 Turning items into wiki pages is not part of the MVP
  The wiki keeps its own workflows; the wiki folder is read by the folder connector like any other. Settles: №Q14.
- 💡 H10 One memex process; the job queue is in the database
  Settles: №Q84, №Q83. Refined by №H42.
- 💡 H14 The web surface is a small part of the memex process, reachable locally and over Tailscale only
  Being local is not enough to be let in: №H33. Settles: №Q30, №Q38.
- 💡 H15 Search returns evidence; written answers are not in the MVP
- 💡 H16 One repository, one directory per subsystem, each connector a separate module with its own manifest
  Settles: №Q81.
- 💡 H17 The plan stays in the wiki under `Plans/MVP` until parf says to move it to the public repository
  Before any move, host names, mailbox names and secret locations are taken out of the pages. Noted under [№M21](DONE.md#M21).
  > 💬👾 2026-12-02 → parf said move: the plan is now in this repository as `Plans/mvp/`; the host-specific parts are in the git-ignored `Deploy.md` ([template](Deploy.md.dist)); the wiki copy is marked as moved by the wiki session.
- 💡 H19 Task IDs are M0, M1, … and are never reused
  The older IDs A.1 to F.6 in the older plan's TODO.md are history; [TODO.md](TODO.md) maps them.
- 💡 H20 Where the older plans and this plan differ, this plan holds
  The agent's rule for reading the two sets of documents, drawn from №D32 but not said by parf in these words.
- 💡 H21 Installation from npm is deferred
  №D15 stands for the product. The MVP is TypeScript and runs from the checkout.
- 💡 H22 macOS is deferred
  №D18 stands for the product. The MVP is built and tried on parf's Linux host only; nothing is done that would block macOS.
- 💡 H23 The desktop popup is deferred
  №D29 stands for the product. The MVP has only desktop capture ([Desktop.md](Desktop.md)).
- 💡 H59 The final soak is 24 to 48 hours with numeric thresholds
  Its length is an assumption, not a schedule (№D36). The thresholds are in [№M20](TODO.md#M20), agreed in [№Q103](RESOLVED.md#Q103): search recall@10 ≥ 0.90 and MRR ≥ 0.75 on the golden set; during a 24-hour soak every test arrival is found within 15 minutes, nothing is lost or stored twice, no job is parked without a reason, spending stays in the daily limit with no paid bulk unconfirmed, the backup check passes, and canaries appear only where Secrets.md allows.

### Sources, ingest and trust

- 💡 H3 Upstream credentials stay with the upstream agents that already hold them
  memex stores no mailbox password and no chat token in the MVP; its only own credential is its bus token. Settles: [№Q95](QUESTIONS.md#Q95).
- 💡 H5 Pages are fetched through the bundled Agent Bus agent `#fetch`, whose guard is already built in
  Fact, from the AB expert review r1, §1: `#fetch` exists as a bundled Agent Bus agent, disabled until enabled on the host. Its guard is already the one №H32 asks for. It returns readable text, or status, headers (`ETag`, `Last-Modified`) and the raw body, and can send conditional headers, which fits №D38. So nothing is built: `#fetch` is enabled as host configuration, asked of the Agent Bus team when the link connector needs it. Answers [№Q90](RESOLVED.md#Q90). memex keeps its own check of the address before asking, as defence in depth. Limits to design around (AB expert review r1, §6): a fetch answer is at most 2 MiB and a bus request at most 1 MiB, so a larger original travels as a bigfile or in parts.
- 💡 H60 What is reused from Agent Bus, what is coming there, and what stays in memex
  Follows №D37 and №D47; revised by the AB expert review r1, §2 and §5 and by the Agent Bus team's decisions ([above](#decided-by-the-agent-bus-team)). **Exists already, used as it is:** models through `#ai`; fetching with the guard through `#fetch` (bundled, to be enabled); mail, chat and folders through their upstream agents; timers through Agent Bus schedules (mail catch-up, the lease sweep, the daily reset of the limit); optionally `#eventlog` for ops alerts (failed jobs, limit reached, connector errors). **Coming in Agent Bus:** FileScan delivering to an agent that confirms each change (P1, ticket T-58). **Not coming:** a bus token for runner pools (P2). **Later:** a web search agent (P3). **Stays in memex:** the item database, ingest, dedup, the job table with leases and retries (Agent Bus locks are in memory, have no fencing and are released by a daemon restart, so they are not leases; its key-value store has no lease rules), the budget (Agent Bus has no per-caller or daily budget), access to its items, search, and secret scanning with its masked text and quarantine (a shared scanner is a later idea, not an MVP dependency).
- 💡 H61 memex's worker is fixed pools of executor agents that serve themselves; the job table stays the source of truth
  Follows №D42, corrected by the AB expert review r1, §1, §3 and §4. **Fact:** an agent the runner serves per message or as a `jsonl` pool gets no bus token and no bus socket, so it cannot call `#ai`, `#fetch` or anyone; that stays so (P2: no). Only an agent that serves itself gets a token, and it runs a **fixed** number of processes, each reading the shared inbox with `share`; the number changes at a reload. An idle process waits and costs memory, not money. **So:** the core `#memex` agent serves itself and owns the database and the job table. The executors `#memex/triage`, `#memex/enrich` and `#memex/research` serve themselves with a fixed number of processes each; they hold no database access and no provider key, call models through `#ai` and pages through `#fetch`, and need no network of their own. **Job traffic:** memex sends a job as a plain send with the job id as the topic, and the executor sends the result back on the same topic; never a call, because a call holds one of at most 64 reply reservations per inbox, for at most ten minutes, and they are gone after a restart. A job is done only when its result is stored. A lost job or result is not redelivered by the bus: the job lease expires and memex sends it again (№H42). Results are idempotent per job id, so a late duplicate is dropped. Nothing in Agent Bus ends a long run of an agent that serves itself (its `deadline` is only the grace period at a stop; AB expert Q&A r2, §0, correcting r1), so **each executor enforces its own run cap** in its code and honours the deadline that travels with the message; the lease is longer than that cap. **Three executors, split by what they may call and how long they run** (AB expert Q&A r2, §1): `#memex/triage` (calls `#ai`; larger pool; runs of seconds), `#memex/enrich` (calls `#ai`, embeddings included; larger pool; short runs), `#memex/research` (calls `#ai` and `#fetch`; small pool; runs of minutes). There is no fetch executor: `#fetch` is the fetch worker, and the link connector's "fetch this address into an item" is a job kind of `#memex/research`, the only executor `#fetch` admits. **One reader loop** in `#memex` takes all results and dispatches them by job id; no waiting read per job, and a late or duplicate result is looked up and dropped (AB expert Q&A r2, §8). **Large text** for a job goes as a bigfile that `#memex` puts on its own record, kept for about the lease plus a margin and deleted when the job is done; bigfiles are transit only (AB expert Q&A r2, §5). **Packaging** (AB expert Q&A r2, §2): one package at the root of the repository, linked from the runner's package directory to `~/src/memex`, so a reload picks up a pull; the plain package serves `#memex`, and the executors are instances of it (`memex/triage`, `memex/enrich`, `memex/research`), each with its own token, number of processes and limits. The connector agents are records only, never instances. A resend can repeat a paid call, and the budget counts that (№H47). **Capacity:** `#ai` runs two processes today, one request each; that is a setting, raised together with the executor pools, as are the memory and process limits, which cover all processes of one agent (512M and 64 processes by default). An `#ai/memex` instance with its own provider key and that key's spend limit is an optional hard money backstop. Pool sizes: №H62.
- 💡 H63 Who owns, maintains and may use the memex records on Agent Bus
  From the AB expert review r1, §3.3 and §3.4. parf's rule, as relayed by the Agent Bus expert: "optimal ACL, at least good enough: no extra rights where they are not needed, but give them where they are". The Owner of every memex record is parf, because an Owner is always a user, whoever registers the record. The grants, record by record, are the table in [Bus.md](Bus.md#access-lists-record-by-record); in short: no `*` and no `@owner` on any memex record (`@owner` admits every agent parf owns, every AI session included); the core `#memex` allows the executors and `#imap/<account>` and has no Maintainers; each connector agent allows only its upstream agents and has `#memex` as Maintainer, which is how `#memex` reads its inbox and creates its subscription; each executor allows `#memex`, plus `#ai` or `#fetch` only if it calls them; `#ai` and `#fetch` admit only the executors that use them, never the core, so **fetching and model calls stay out of the core**; `#imap/<account>` admits `#memex` with destructive operations off; `#filescan/wiki` gives `#memex` the read role. Connector agents are only inboxes: no process, no token. Subscriptions on upstream agents are created by `#memex`, never by a session or a person (№D41); the present mail subscription was made by parf, keeps working, cannot be listed or removed by memex, and is recreated by `#memex` when the mail source goes live. Known limit: "allow" also lets a name read that agent's inbox (so `#ai` on an executor's list could take its jobs); ticket T-59 will narrow it ([above](#decided-by-the-agent-bus-team)). All of this is host configuration: memex asks the Agent Bus team with the exact record names, and the Agent Bus team carries it out.
- 💡 H62 Buffer sizes, first proposal
  Follows №D44; every number is the agent's and is replaced by measured ones in [№M23](TODO.md#M23). Facts used, from the Agent Bus documentation (04-messaging, 03-records-channel, runner/operations, agents/imap, agents/filescan, agents/subscriptions): queued messages live in the daemon's memory and are written to disk as one batch once a minute; taking a message is at-most-once; a strict channel that is full refuses the send; an IMAP or chat subscription sends each copy once and drops it when refused, with no retry; FileScan keeps sending a change until the target accepts it; an executor process takes a message only when it is free. Corrected by the AB expert review r1, §1, §3 and §4: executor pools are fixed, not on demand (№H61), and every Agent Bus number is tunable.
  Three rules behind the numbers. **Strict everywhere**: all of it is work, and a ring would lose the oldest silently. **A connector agent's inbox is sized by how its upstream behaves when refused**: one that drops needs headroom, one that resends needs little. **An executor inbox is kept short**, a few messages per process, because the durable buffer is the job table, not the bus: a job waiting in an inbox already holds a lease and, for paid work, reserved money (№H47), and whatever sits in the bus can be lost within the one-minute window.

  | Channel | Bound | Overflow | TTL | Why |
  |---|---|---|---|---|
  | inbox of the mail connector agent (exists: `#memex/mail.in@<host>`, registered with 1000) | **250**; memex asks the Agent Bus team to lower it | strict | none | The bound counts messages, and the daemon holds each one in memory. Worst case 250 mails at the 256 KiB forward cap is about 64 MiB. IMAP forwards at most 100 arrivals a minute per folder, memex drains without a model call, and catch-up recovers whatever is refused, so headroom beyond a few minutes of outage buys only daemon memory |
  | inbox of the folder connector agent (`#memex/folder.in`, once FileScan delivers to an agent, ticket T-58) | 500 | strict | none | FileScan resends until accepted, so refusal is safe and a first load simply flows through at memex's speed. Inline text is at most 32 KiB, so the worst case is about 16 MiB. A short inbox also keeps a waiting message well inside the one hour FileScan keeps a large file |
  | inbox of the chat connector agent (`#memex/chat.in`) | 1000 | strict | none | Chat subscriptions drop a refused copy; Telegram replays what arrived while it was down, Slack does not. Messages are a few KiB of text, so the worst case is about 5 MiB |
  | inbox of the pre-classification executor | 32, with a fixed pool of 8 processes | strict | the job lease, proposed 10 minutes | four waiting messages per process. A message older than its lease has been taken over by a new attempt, so it must not be worked on |
  | inbox of the enrichment executor | 64, with a fixed pool of 8 | strict | the job lease, proposed 10 minutes | the same rule; several enricher jobs per item, so twice the depth |
  | inbox of the research executor | 4, with a fixed pool of 2 | strict | the run's time cap, proposed 1 hour | runs are long and the most expensive thing memex does; a queue of them would only hide spending |
  | inbox of the core `#memex` agent (results from executors, requests from surfaces) | 1000 | strict | none | must always have room for the results of everything in flight (at most 18 processes) plus callers; an executor whose result is refused waits and sends again. Results are small |
  | inbox of `#fetch` | its own setting; not ours | | | executors that are refused there wait and retry |

  Sizes checked against the AB expert Q&A r2, §3: the sum of the worst cases of all memex inboxes stays under about 100 MiB (mail 64, folder 16, chat 5, core about 4, executors under 1, because jobs are small and large text travels as a bigfile). A deep inbox also means a bigger once-a-minute write.
  One reader per inbox (AB expert review r1, §3.1): only `#memex` reads its own inbox and each connector agent's inbox (by naming the inbox); only an executor's own processes read its inbox, sharing it. A second plain reader is refused, which looks like loss. `#ai` runs two processes today, so 18 executor processes need `#ai` raised with them. Not buffers of ours: the inbox of `#ai` (its owner's; executors that are refused there wait and retry the same way) and FileScan's temporary store for large files (its one-hour default is kept). The only unbounded buffer is the job table in the database, which is durable. The dispatcher inside memex sends pending jobs oldest first within their priority while the executor inbox accepts; on a refusal it leaves the job pending, counts no attempt, and tries again after a short growing pause. The daily limit is checked before a job is sent, so a full inbox never holds money that cannot be spent. Pool sizes are part of the proposal: the real ceiling is what `#ai` and the daily limit allow, which is measured.
- 💡 H9 Source settings live in the database and are changed through the API
  So the Sources screen, the CLI and a bus message all change the same thing. Settles: №Q74.
- 💡 H11 The original of every item is kept; attachments are recorded but not extracted
  Settles: №Q7, №Q6. Refined by №H51.
- 💡 H12 Untrusted items are stored and marked, and nothing paid runs on them
  Settles: №Q10. Narrowed by №D49: memex judges no sender. Everything an upstream delivers is trusted for its source, and filtering senders is the upstream agent's part. The trusted/untrusted mark stays in the item model, set only by a rule that is not about a sender: for example a caller on a surface whose principal has no right to add as trusted. No mail, chat or folder item is untrusted in the MVP.
- 💡 H13 A file removed from a folder archives its item; nothing is deleted silently
  Settles: №Q77.
- 💡 H27 Everything enters through a source
  Refined by №H53: adds from all surfaces go through one note source and one link source, with the surface recorded on the item and trust taken from the caller's role. Research results enter through the internal research source. Ingest has one way in, and every item has a source to answer for it.
- 💡 H29 The bus is a buffer and the upstream is the authority: commit first, then work; recover from the upstream
  Rewritten after the AB expert review r1, §3.1: the bus is a buffer, and the upstream's own state is the authority. Taking a message from an inbox is at-most-once; `ack` and `done` are business receipts, not delivery guarantees, and upstreams ignore them, so no recovery is built on them. The rules: (1) memex takes a message and commits it raw to the database in one transaction, and only then works on it, which keeps the loss window tiny; (2) ingest is idempotent by source key, because after a daemon crash a message can be handed over again with the same message id; (3) for mail, "told received" means the IMAP `seen` flag set after the commit, and nothing in Agent Bus depends on it; (4) what was refused, or lost in the bus's one-minute write window, is recovered from the upstream: for mail by catch-up in date windows with deduplication by UID under the same UIDVALIDITY (№H40), run on an Agent Bus schedule; (5) for folders, FileScan will resend each change until `#memex/folder.in` confirms it as stored (P1, ticket T-58; [№Q101](RESOLVED.md#Q101)). Until T-58 exists there is no folder source: to a queue FileScan counts a change as delivered once the bus queued it and never resends.
- 💡 H32 Every fetch is guarded
  The host name is resolved once, every address it resolves to is checked, and the connection goes to the checked address. Private, loopback, link-local and tailnet addresses are refused, again after every redirect. Caps on bytes, time and number of redirects. Nothing is fetched for an untrusted item. **Fact (AB expert review r1, §1):** the bundled `#fetch` agent already does exactly this (one resolution, every answer checked, a pinned numeric connection, public destinations only, at most five redirects each re-checked, caps, no retries of its own, every answer marked untrusted). memex adds only its own check of the address before asking.
- 💡 H36 Sizes are capped
  One limit for the stored original and one for what is sent to a model. Text is cut to the model limit and the cut is recorded on the result.
- 💡 H40 Mail is keyed by mailbox, folder validity and message number, not by Message-ID
  The source key is the mailbox with the server's UIDVALIDITY and UID. Message-ID is chosen by the sender, so it is stored as data only. An update never lowers an item's trust and never replaces content with content from a different sender; a second mail claiming the Message-ID of an earlier one from another sender is a new item that points at the first. **Catch-up** (AB expert Q&A r2, §4): the IMAP agent has no query by UID range, so the saved position is a date window plus the highest stored UID under the same UIDVALIDITY. Catch-up searches by date from the day of the last stored mail, a page of at most 100 at a time, keeps what is not yet stored (deduplicated by UID), and narrows the window when a page is full. It runs at start and on an Agent Bus schedule, one at a time. It reads without marking, and marks a mail read only after the commit (№H29). **A mail above 256 KiB is not forwarded at all** (dropped as oversize) and cannot be read whole: catch-up must find it, and memex gets it in parts, the large part as a bigfile on the IMAP agent's record. If the server resets UIDVALIDITY, memex does a bounded resync, deduplicated by key, behind the estimate guard (№H24). An admin operation resets a position by hand. A query by UID would be a small proposal to the Agent Bus team if paging by date hurts.
- 💡 H45 A link has one item per canonical address, across sources
  The source key of a link is its canonical URL. A research run that needs a page already stored links to the existing item and fetches again only when the stored copy is stale, asking conditionally with the stored `ETag` / `Last-Modified` (№D38).
- 💡 H53 The connector contract is drawn from the first two connectors, not designed first
  Folder and mail are built first; the contract is then extracted from what the two share (№D33). №D4 is unchanged: each connector is a module with its own settings.
- 💡 H57 Who could see a thing upstream is recorded now and enforced later
  Mail recipients and chat membership are stored with the item as data. In the MVP every item is private to its owner anyway (№D21); sharing by upstream audience is FUTURE (№D20).
- 💡 H58 A connector's saved state has a format version
  With a rule for upgrading it or resetting it. Detail left for later.

### Models, cost and enrichment

- 💡 H4 Models are reached through the bus agent `#ai`, and vectors are kept in memex's own database
  No provider key inside memex. For pre-classification the route through `#ai` is decided (№D31); for the rest it is a hypothesis, settled by the evidence of [№M0](TODO.md#M0): [№Q89](QUESTIONS.md#Q89).
- 💡 H24 No paid work in bulk starts by itself
  The first load of a folder, a mail catch-up backlog and any re-run larger than one item show an estimate (items, calls, expected cost) and wait for the admin's confirmation. A changed item re-runs paid enrichers only when its content hash changed. The mechanics behind №D24.
- 💡 H28 The item and its first jobs are written together
  Events are job records, not messages that can be lost. Refined by №H43: free enrichers start at ingest; paid enrichers wait for "route decided".
- 💡 H34 Sending content to an external model is a choice per source
  Under review after №D39 (classification and summary are required): see №Q99. Until answered: an item whose source does not allow external models does not silently skip the required enrichments; it shows "required enrichment waiting: no allowed model" in status and on the item. Each source has a setting "external models allowed", off by default for mail, chat and folder sources and on for the note and link sources. It is checked before every model call. Off, or untrusted, means no call. The add-a-source flow asks the question explicitly and the status shows the answer for every source, because with the default nothing from mail, chat or a folder is enriched by AI until the admin has switched it on. A local embedding model, which would lift this for vectors, is FUTURE.
- 💡 H41 Long items are embedded in chunks, and vectors carry their model
  Each chunk points back to its item; search results are rolled up per item. Every vector is tagged with its model and size, and only vectors of the same model are compared. Changing the embedding model is a guarded re-run into a second index kept side by side until the switch.
- 💡 H42 The job queue has the usual safety rules, and is not written by us if a library fits
  A job has a capped number of attempts with growing pauses, then is parked as failed and listed under "To confirm" and in the status. A running job holds a lease that it must renew, so a dead worker's job is taken over. An arrival that cannot be ingested leaves a "could not be ingested" record so the upstream can still be told "received". At most one pending enrichment per item; a newer version replaces the pending job; folder changes wait a short settle time. Jobs of the note and link sources go before backfills. If [№Q45](QUESTIONS.md#Q45) ends with a PostgreSQL server, an existing queue library (pg-boss or Graphile Worker) is used and no worker of our own is written; our own minimal worker only for the embedded engine.
- 💡 H43 Free enrichers start at ingest; only paid ones wait for the route
  Exact-copy dedup by hash, near-copy dedup by text fingerprints, rank by recency and the full-text index need no model and no route, so a pre-classification outage does not stop everything. Paid work is as few calls as №D31 allows: one Jev call for route, category and tags, one text call for title and summary, and the embedding separately. Whether one call could do all of it is checked in [№M0](TODO.md#M0). The cost per item is shown in the status.
- 💡 H44 Keyword and vector results are merged by rank, and visibility is filtered inside both queries
  The two result lists are merged by reciprocal rank fusion; the stored ranking signals are applied after the merge. The visibility filter is part of the keyword query and of the vector query, not a step after the top results are cut, so a hidden item can neither appear nor push a visible one out.
- 💡 H47 Money is reserved before a call and settled after
  The estimated cost of a call is taken from the daily limit before the call and corrected when the real cost is known, so parallel work cannot overshoot. A research run also has caps on steps and on elapsed time.
- 💡 H48 What a model returns is checked by code
  Labels and categories only from the configured sets, fixed shapes and lengths. Anything else is a failed job, never stored.
- 💡 H49 A golden set measures every change
  About 50 items with their expected route and category, and about 30 queries with their expected hits. It runs on every change of instructions, model or thresholds; the scores are recorded and are part of the acceptance of pre-classification, enrichment and search.
- 💡 H50 Every derived result says what made it, and a person's correction sticks
  Model ID, instruction version and input hash are stored with every result. A manual override is never overwritten by a re-run. "Stale" means: the version that made it is not the current one; re-deriving stale results goes through the estimate.

### Research

- 💡 H6 A research run ends in a report: one more item, with its references, linked to the request
  The pages it fetched are stored as reference items. No wiki page is written (№H7). Settles: [№Q88](RESOLVED.md#Q88).
- 💡 H18 A research request counts only from a source that accepts research, and each run has limits
  Settles: [№Q97](RESOLVED.md#Q97). Limits: №H47. After №D49 the gate is the source's setting "research requests accepted", not a judgment about the sender: whoever the upstream lets through on such a source can ask.
- 💡 H25 A research run starts only on an explicit command from someone who may start research, or on the owner's confirmation
  Starting research is a right. The admin has it and can give it to another principal (for example desktop capture). Three ways a run starts: an add marked as research from a principal with that right; a message that carries the research marker, delivered by a source (№D49: whatever a source delivers is trusted), on a source that accepts research requests; the owner confirming a research suggestion. An add marked as research from a principal without the right becomes a research suggestion. The research marker is recognised without any model: it is a setting of the source, and the connector reports it with the candidate. Jev's label alone never starts a run, least of all on forwarded, quoted or fetched text. Settles: [№Q96](QUESTIONS.md#Q96), [№Q97](RESOLVED.md#Q97).
- 💡 H26 What a research run creates does not start more research, and a run stays inside its request's limits
  A run needs "external models allowed" (№H34) on the source its request came from. Its references and its report are marked as made by research, get the route content without a Jev call, and inherit the request's owner, visibility, trust and that setting. The run acts as the request's owner. Each add of a request is a request of its own; a message delivered twice by its upstream is still one item and one request.
- 💡 H39 A research run fetches only addresses it was given (amended by №D51)
  It fetches, through `#fetch`, addresses named in the request or returned by a search tool, never an address the model wrote after reading content. Search queries are built before private items are read, or the step that reads private items cannot fetch. Otherwise a fetched page could make the run send private text out inside an address. If search comes from an online model through `#ai` ([№Q98](RESOLVED.md#Q98)), the same holds for what that model is given.
- 💡 H46 A report cites its references claim by claim
  Each claim points to the reference item it rests on. The report records its run, the model and the instruction version.
- 💡 H52 Research in the MVP is link-based first; a bare topic only if a search provider is found (№D51: bare topics stay, through an online model on `#ai`)
  A request without a link needs web search, which does not exist on the host. [№M0](TODO.md#M0) looks for a provider. If one is found, the bare-topic journey stays in the MVP; if not, it moves to FUTURE. parf decides through [№Q98](RESOLVED.md#Q98).

### Access and secrets

- 💡 H8 Owner and visibility exist on every item from the first step, with one user
  Every read passes the visibility filter. No registration, no groups screen and no share links in the MVP. Settles: №Q40, №Q67.
- 💡 H30 Every caller that is not a person is a principal of its own
  A bus agent or a token client has its own scope, and the default scope is nothing private. Each client has its own token with a fixed role; AI clients and syndication readers never get admin operations. Settles: №Q17, №Q37.
- 💡 H33 The web surface asks who you are even locally
  A token or session is needed on the local network too; requests are checked for the expected host and origin; every write carries a one-time form token.
- 💡 H35 Secrets are kept out of ingested content by three guards
  A written-out exclude list for folders, required on the FileScan instance and checked again by the connector; a simple scan for secret-shaped strings before anything is stored; and an admin operation that purges an item everywhere. Refined by №H51. Details: [Secrets.md](Secrets.md).
- 💡 H37 Backups are readable by their user only and stay out of Git and synced folders
  Encrypted once encryption exists.
- 💡 H38 Every setting and every kind of data has one subsystem that defines it and named writers
  [Data.md](Data.md) says "defined by" and "written by" instead of "owns".
- 💡 H51 Originals are append-only and never altered; what is masked is a derived text
  An item points at its current original; an update adds a new original with its content hash and keeps the old one. A secret-shaped hit never changes the original: models, search and display get a masked derived text, and an item with a real hit is held back (quarantine) for the admin. Each item records the version of the scan patterns it was checked with; when the patterns change, a free re-scan job runs.
- 💡 H54 Access grows with the surfaces
  The skeleton has an owner on every item, the visibility filter inside the single read function, one admin token, and a cheap test that a second user's item stays hidden. Scoped principals and one token per client (№H30) arrive with the MCP and bus surfaces.

### Running it

- 💡 H55 Every item can explain itself
  The history of an item's events and jobs is kept; finished jobs are not deleted. Every call to another agent records the bus message ID. A CLI command shows the whole story of one item (proposed name: memex trace).
- 💡 H56 Backup is a dump made by the database from inside the memex process
  Not a copy of files under a running database. A scheduled restore-and-count check restores the latest backup to a scratch place, counts items, and reports the result in the status.
