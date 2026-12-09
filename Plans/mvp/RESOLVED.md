# memex MVP: resolved questions

Answered question threads, moved out of [QUESTIONS.md](QUESTIONS.md) on 2026-12-02 whole: question, suggestion, options and every answer, with their IDs unchanged. They apply to the MVP plan; the rules they produced are in [DECISIONS.md](DECISIONS.md). Host-specific details of the answers (record settings, subscription ids, request routes) are in the git-ignored `Deploy.md` ([template](Deploy.md.dist)).

## Answered 2026-12-09

- ✅ Q88 What does a research run produce, and who does the research? <a id="Q88"></a>
  parf: "URL => research => ..." and "у нас многие ingest задачи будут проходить как research" ([№D30](DECISIONS.md#D30)). Today the same thing is done by hand in the wiki: the "Auto-summary" and "Research tickets" workflows in the wiki's `AGENTS.md` save a snapshot of each fetched page and write one page per subject with fixed sections and a list of sources.
  Needed before: [№M9.2](DONE.md#M9.2).
  - ( ) **Enrich only**: fetch the page, keep the original, run the usual enrichers. Research adds nothing of its own
  - ( ) **Report inside memex**: the research pipeline fetches the given page, or finds pages on the given topic, stores each as a reference item, and writes one report (what it is, why it may matter to the owner, key facts, limits, related items already stored, references). No wiki page 🌟
  - ( ) **Subject page inside memex**: as above, and the result is kept as one page per subject that later research updates instead of duplicating, as the wiki's entity pages do ⭐
  - ( ) **Passed to an agent session**: memex only recognises and tracks the request; an agent session does the research and writes into the wiki. If that session is the wiki session, this contradicts the older line "the wiki session stays wiki-only and is not the importer" ([DECISIONS.md](DECISIONS.md#not-carried-over))
  > 💡👾 The second option for the MVP, shaped so the third can grow out of it: the report records its subject, so a later run on the same subject can find it.
  - (x) as the second option: a report inside memex
  - 💬 👤parf (2026-12-09) "Report inside memex"
  > 💬👾 → №D51; the code already does this (№H6).

- ✅ Q97 Who may start research, and what may one run cost? <a id="Q97"></a>
  A research request costs fetches and model calls, and a public mailbox can receive one from anybody.
  Needed before: [№M9.1](TODO.md#M9.1), [№M9.2](DONE.md#M9.2).
  > 💡👾 The admin, by an add marked as research; the item's owner, by confirming a suggestion; a principal the admin gave the right to (for example desktop capture); and anyone a source delivers from (№D49), by a message carrying the research marker, on a source that accepts research requests (off by default for folders) and allows external models. Anyone else's request becomes a research suggestion. One run has caps on references fetched, steps, elapsed time and money ([№H47](DECISIONS.md#H47)); reaching one stops the run and the report says so.
  - 💬 👤parf (2026-12-09) as built: "As built"
  > 💬👾 → №D51; №H25 and №H18 stand as written.

- ✅ Q98 Where do references for a bare research topic come from? <a id="Q98"></a>
  For a link the reference is given. For "research X" something must find pages, and no web search service is known on this host: a fetch agent reads a page it is given and does not search. [№M0](TODO.md#M0) looks for a search provider reachable through the bus or through a model that can search.
  Needed before: [№M9.2](DONE.md#M9.2). Under [№H52](DECISIONS.md#H52) the answer also decides whether the bare-topic journey is in the MVP at all.
  > 💬👾 (2026-12-01) After [№D37](DECISIONS.md#D37) the suggestion is a reusable agent: the spike looks for a provider, and what it finds is wrapped as an Agent Bus agent, not called from inside memex.
  > 💬👾 (2026-12-01) From the AB expert review r1, §1 and §2: Agent Bus has no web search agent, and whether an online (searching) model works through `#ai` is untested. The Agent Bus team (2026-12-01) put a web search agent (P3) at **later**, with provider and key as parf's decision. So: [№M0](TODO.md#M0) tries an online model through `#ai` first.
  - ( ) an online model through `#ai`, if the spike shows it works; bare topics stay in the MVP 🌟
  - ( ) a web search agent on Agent Bus (P3, later): parf picks the provider and the key; **web search as a reusable Agent Bus agent**, built on the provider the spike finds; memex calls it and any other agent can; bare topics stay in the MVP, with the fetch rule of [№H39](DECISIONS.md#H39) ([№H60](DECISIONS.md#H60))
  - ( ) a search provider called from inside memex
  - ( ) none is found: the MVP researches links only, plus what memex already holds; a bare topic is answered "no references, send links", and bare-topic research moves to FUTURE ⭐
  - ( ) bare topics are passed to an agent session that has web search of its own (the fourth option of №Q88, for this case only, with the same conflict noted there)
  - (x) an online model through `#ai`, plus what memex already holds
  - 💬 👤parf (2026-12-09) "when URL - spider + personal AI knowledge, topic/text - web + personal"; the spider follows links the model picks
  > 💬👾 → №D51; bare topics stay in the MVP (№H52).

## Answered 2026-12-01

- ✅ Q92 Which upstreams are connected first?
  [№D33](DECISIONS.md#D33) names the wiki folder as the first source and mail as the second. This asks for the rest and confirms the two.
  Needed before: [№M7](TODO.md#M7), [№M5](TODO.md#M5), [№M6](TODO.md#M6).
  - [ ] the wiki directory through the existing `#filescan/memex` (a second subscriber next to the RAG one; its exclude list already keeps the wiki's secrets directory, its raw sources and its log out) 🌟
  - [ ] the mdhouse directory through the existing `#filescan/mdhouse`
  - [ ] mailbox `<mailbox>`, its own folder on `#imap/<account>` 🌟
  - [ ] another mailbox with a filter (one of the other `#imap/<account>` agents)
  - [ ] one Telegram chat on `#telegram/<owner>` 🌟
  - [ ] one Slack channel on `#slack`
  - 💬 👤parf (2026-12-02) created the Telegram group for memex and added it as the chat source.
  > 💬👾 (2026-12-02) → chat source `tg-memex` live through `#telegram/<owner>`; messages are stored and found by search. Slack was deferred.
  - 💬 👤parf (2026-12-04) asked to send messages from the project's Slack channel into memex ingest like Telegram.
  > 💬👾 → the Slack channel forwards to `#memex/chat.in` and has its own private chat source. A fresh owner post was stored and found by search. External models and automatic research are off for the Slack source.

- ✅ Q103 Which scores must search reach, and what do the soak's thresholds say? <a id="Q103"></a>
  The golden set of №M18 now exists: 32 queries, each in other words than its page, with the page as the expected hit (kept with the owner's data, not in this repository: it names his pages). First run on the live database (2026-12-02, wiki folder plus mail and notes, 222 items): **recall@10 = 1.0, MRR = 0.884**, no misses. №M20 needs numeric thresholds agreed before its soak.
  > 💡👾 Search: recall@10 ≥ 0.90 and MRR ≥ 0.75, checked after every change of model, weights or thresholds (today's run leaves room for a weaker model). Soak (24 h): every test arrival (mail, chat message, changed file, link, research request) found by search within 15 minutes; 0 lost and 0 stored twice against the upstream counts; 0 jobs parked without a reason; spending ≤ the daily limit and no paid bulk without a confirmed estimate; the backup check passes; the canary check finds canaries only where Secrets.md allows.
  - (x) 🌟 As suggested
  - ( ) Stricter: MRR ≥ 0.85
  - ( ) Other: say which
  - 💬 👤parf Q103 ок
  > 💬👾 → thresholds written into №M20 and №M18 (TODO.md) and №H59 (DECISIONS.md), 2026-12-02.

- ✅ Q102 Where does the database live, now that the sandbox allows writing only in the agent's work directory?
  parf: "~/var/memex/ << db data" ([№D11](DECISIONS.md#D11)). From the AB expert Q&A r2, §2: inside the Agent Bus sandbox the only writable host directory is the agent's own work directory; `~/var/memex/` is not writable from there. Every Agent Bus setting is tunable, so the sandbox could be given one more writable directory. Tied to [№Q45](QUESTIONS.md#Q45): an embedded engine writes files in that directory; a PostgreSQL server is reached over the network instead. Needed before [№M1](TODO.md#M1) and [№M2](TODO.md#M2).
  > 💡👾 Keep №D11: ask the Agent Bus team to allow `~/var/memex/` as a writable directory for `#memex` only. If that is refused or takes long, start in the work directory with a raised disk limit and move later.
  - ( ) ask the Agent Bus team for a writable `~/var/memex/` in the sandbox of `#memex`; №D11 holds 🌟
  - ( ) the database in the work directory of `#memex`, with a raised disk limit and backups taken from there (what the AB expert recommends; №D11 changes) ⭐
  - ( ) a PostgreSQL server, reached over the network (needs the network grant, which opens the whole host network to `#memex`)
  - ( ) the sandbox off for the core agent only (the AB expert advises against it)
  > 💬 👤parf я уже говорил - ~/var/memex
  > 💬👾 → №D11 holds. Asked the Agent Bus team (2026-12-01) for a writable `~/var/memex/` in the sandbox of `#memex` only; executors get no access.
  > 💬👾 → the Agent Bus team: no new runner feature. The runner's `agents.json` disables the plain `memex` package and declares the instances `memex/core` (named `#memex@<host>`, `limits.disk` about 20G, a soft check) and `memex/triage`, `memex/enrich`, `memex/research`; the database lives in the runner work directory of `memex/core` (`<runner dir>/work/memex/core`), the only writable place in the sandbox and invisible to the executors; `~/var/memex` is a symlink pointing at it, for the CLI on the host and for backups, and stays the path people use. No new runner feature; the Agent Bus team applies the entry and reloads when M1 is deployed (2026-12-01).

- ✅ Q101 FileScan cannot deliver to an agent: how does the folder connector receive changes?
  №D45 says every agent is its own queue, but FileScan's `sub add` accepts only a queue or RAG and refuses other agents as `agent_contract_missing` (docs/agents/filescan.md): it needs a target that confirms each file, as RAG does. Blocks the folder connector (M7), not the mail test.
  > 💡👾 Change FileScan (Agent Bus, parf's project) to accept any agent that declares the confirm contract RAG uses; `#memex/folder.in` then confirms a file once it is stored. This also makes FileScan reusable for other agents (№D37).
  - ( ) FileScan accepts agents with a declared confirm contract 🌟
  - ( ) an exception: one queue record only for FileScan
  - ( ) `#memex/folder.in` answers as if it were RAG (`as rag`)
  > 💬👾 → Answered by the Agent Bus team (2026-12-01), not by parf: **yes to the first option**. FileScan will deliver to an agent that confirms each change (proposal P1 of the AB expert review r1, §3.2; ticket T-58). No queue record as an exception; imitating RAG is ruled out by the same review. [№M7](TODO.md#M7) depends on T-58. Facts kept for the connector: large files only for a subscription added for them, kept one hour by default, the FileScan instance must admit the downloader, nothing over 32 MiB is sent.

- ✅ Q100 Delivery infrastructure: where do upstream agents deliver?
  parf: "надо пересылать на наш нормальный agent, не на AI chat - мы должны продумать инфраструктуру" (№D41). Blocks the first mail test on `<mailbox>` (`#imap/<account>`, folder `wiki`; the AB agent is ready).
  From the Agent Bus docs (03-records-channel, 04-messaging): an agent's inbox and a 📮 queue both keep messages while the reader is down, bounded by TTL and capacity; `consume` is at-most-once (a reader that dies after taking a message loses it); queue state is flushed to disk once a minute. IMAP forwards each mail once; FileScan resends what is not confirmed and accepts only a queue or RAG.
  > 💡👾 One 📮 delivery queue per source, owned by parf (or a memex record), named `memex/in/<source>` (first: `memex/in/mail-wiki`), with a long TTL, a bound, and an ACL that admits only its upstream agent as publisher and `#memex` as reader. Upstream agents subscribe the queue, never an agent. memex drains it and stores at once; anything lost in the at-most-once window or the one-minute flush is recovered by the connector's catch-up from its stored position (№H29, №H40). The queue can exist before memex does: mail collects there now, and M0 tests it by reading the queue.
  - ( ) one delivery queue per source, `memex/in/<source>`; upstreams subscribe the queue 🌟
  - ( ) one shared queue `memex/in` for all sources; the connector is told by the sender
  - ( ) deliver straight into the `#memex` agent's inbox (needs the agent registered first; FileScan still needs a queue)
  > 💬 👤parf memex/in/mail  (wiki тут уже не при чем)
  > 💬 👤parf we do not need separate queues in AB / every AGENT = queue in / queueu out
  > 💬👾 → Later the same evening: the target is the agent `#memex/mail.in@<host>`, with an IMAP subscription made by parf; the queue records are to be removed (№D45).
  > 💬👾 → One delivery queue per connector, not per mailbox: all `#imap/*` mail goes to one queue. Name, by parf's follow-up "memex/mail.in@host; memex/NAME@host - thats how AB wants them": **`#memex/mail.in@<host>`** (one `/` only; the first try with two slashes was refused, and an interim `memex.in.mail` was replaced): registered 2026-12-01, owner parf, 📮 strict, bound 1000, no TTL, ACL `@owner`, `#imap/<account>@<host>` (`#memex` added when it exists). `#imap/<account>` folder `wiki` subscribed to it from UID 3. Next queues by the same rule: `memex/folder.in`, `memex/chat.in`. Recorded as №D43.

- ✅ Q90 How are web pages fetched?
  No fetch agent is running: the fetch package is only available on the Agent Bus runner, not enabled (from the hand-over notes; to verify in [№M0](TODO.md#M0)).
  Needed before: [№M8](TODO.md#M8).
  > 💬👾 (2026-12-01) After [№D37](DECISIONS.md#D37) (Agent Bus is required; reusable components are built there) the suggestion is the first option, and "works without Agent Bus" is no longer a reason for the other two.
  - ( ) **a reusable Agent Bus fetch agent**: enable the existing fetch package and build the fetch guard of [№H32](DECISIONS.md#H32) into it, so every agent on the bus gets guarded fetching; memex asks it ([№H60](DECISIONS.md#H60)) 🌟
  - ( ) memex fetches pages itself (memex then needs outside network access, and the guard is built twice)
  - ( ) both: the bus agent where there is one, direct otherwise
  > 💬👾 → Answered by fact (AB expert review r1, §1): `#fetch` exists as a bundled Agent Bus agent with the guard of №H32 already built in; it is disabled until enabled, returns `ETag` and `Last-Modified` and sends conditional requests (№D38). Nothing is built. Enabling it is host configuration, asked of the Agent Bus team when needed. memex keeps its own address check. Recorded in №H5.
