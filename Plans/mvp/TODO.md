# memex MVP: TODO

Outcomes of the MVP, not implementation steps. Scope: [README.md](README.md). Words: [Glossary.md](Glossary.md).

## Build status (2026-12-02)

**Deploys on 2026-12-09** (CEO, each after a backup; the commit is shown in the login page footer): 47c866d (№M26 web refresh), 7f53de4 (login page, №M29 votes, schema 8), b22b9cb (Agent Bus SDK 1.1.9, №M28 groups, schema 9, upstream agents refused commands), da7b38b (one page for feed and search, the new add page, sessions that last 30 days, FileScan status check, №M7 and №M16 fixes), cdadf8d (source titles, Markdown shown as formatted text), c559333 (archive with undo, unarchive, delete with confirmation, icons, asset addresses that change with each build, the pager, the logo), 97e4567 (keyboard shortcuts), 4aac7b8 (№M32 summaries that add to their title; the 20-item preview was run, the re-summarize of old items waits for the owner's Go) and 5eab9b1 (№M30 weighted categories, schema 10; the start backfill gave 202 items a list, none left uncategorized). Then d52b9c8 (research reports and the pages they cite take their request item's categories; the start backfill filled 36) and 144da4c (the feed redesign: a left panel with filters and counts, one top row, two-column cards, day headers). Then f7b70dd (a fetched link gets a category; a refetch of the same text spends nothing), 84604f1 (№M31 re-categorize; the first run, on parf's Go, categorized 4 items and showed the estimate was too low, fixed after) and 7ab9e57 (№M31 suggest categories; the card's star on hover). Links already stored without a category are left to №M31's re-categorize.

**Deploy on 2026-12-16** (CEO, after a backup, on the CTO's READY): 064d847, the audit gaps, the №D57 fix and the short name `mmx`; schema 14, smoke and the backup check passed. Golden items: route 93.6%, category 94.0%, no thresholds agreed yet. Golden search failed with MRR 0.681 (recall@10 1.0; agreed at least 0.75; 0.884 on 2026-12-02). Cause: bonuses for new items and for reports that never aged out and counted in relevance. Fixed in 7ef36eb, deployed the same evening: **recall@10 1.0, MRR 0.789, pass**. Of the rest of the drop, the growth of the base explains a part (0.835 with only the older items, CTO) and about 0.05 is unexplained, likely the new summaries of 2026-12-10. `memex agent migrate go` and revokes are allowed again.

**Deploys on 2026-12-10** (CEO, each after a backup, only on a CTO "READY" commit; smoke tests before each, [№D56](DECISIONS.md#D56)): 7b1360a (research reports show on their request item, with a start backfill that linked 6 runs; page and link bodies as Markdown; the route select; №M34 Important ranked like Hacker News and a List view; tag titles "Top tags · 3M" / "New tags · 2W"; tooltips kept on screen; Sources and Status in the gear; To confirm hidden at 0; the panel toggle inside the panel; the New/Relevant/Important order switch; Clear only for real filters), ca8b18b (test tiers, [№D56](DECISIONS.md#D56): smoke 5 tests in about 1.5 s, the major tier in about 15 s from about 309 s), b3ed305 (pages fetched by #fetch and converted here, #tinyfish only as a fallback with its Markdown cleaned, `memex pages repair`; [№D55](DECISIONS.md#D55) packed re-categorize, 20 items a call; one run cost with the $0.01 floor for the estimate, its label, the one-click check and the ceiling), 1725982 (Light / Dark / Auto theme, default Auto; no "0" counts), aa8fbe5 (items whose source has no row, such as "web" from the add page, are eligible by their own external-models flag; the 14 were then categorized for $0.0009), 654269f and 1356cea (#fetch's answer is its own text under the site's content type, never raw HTML: it is cleaned and re-split; `memex pages repair --item`; item 317 renders its headings and lists after a repair). Exact page bytes would need #fetch `curl`, an access decision kept for parf.

**State at the stop on 2026-12-10** (parf powered the host off after the last deploys): the last commit handed to the CEO for deploy is the one carrying №D57 (schema 12), with summarize@3 and the №M31 web pieces before it. The next steps, in order:
- №M27 cutover: **done 2026-12-10** (CEO with the Agent Bus team, on parf's Go). The five runner names, the eight memex records and their access entries are bare; smoke 5/5 after the restart. Checked again 2026-12-16: the core answers to both spellings and no memex record is listed with a realm.
- №D57 bus-agent grants: live, `#mx/ceo` may add, `#claude/wiki.3` has none (checked 2026-12-16 with `memex agents` and the dry run). **Do not run `memex agent migrate go` or a revoke** until the defects W1 found on 2026-12-15 are fixed on the live host: one agent in two spellings gets two grants and a revoke removes one, an admin can be downgraded, a second run grants a revoked agent again, a hand-made row can lose rights. Fixed and reviewed (e93b3f9, in dev 56fd605); both are allowed again once that release is deployed.
- summarize@3: done; on 2026-12-16 `memex resummarize --stale` found nothing stale on the live host.
- Short name `mmx` ([№D59](DECISIONS.md#D59)): the command with its short forms, the MCP server and its tools, the web CSS prefix and the new token prefix are in dev 0884a1d; the team names are the CEO's part.
- Acceptance tests found missing by the 2026-12-10 audit: written by W2 (`accept-core-tests` bbde71a, test-only) for №M1, №M3–№M6, №M8–№M12, №M16–№M19, №M22 and №M24; every clause passed against current code, no product failure. Integrated in dev 094e7e9 (check clean, smoke 5/5).
- Gaps the 2026-12-10 audit found in code, worked on from 2026-12-16 on parf's Go: **closed in dev 0884a1d, each reviewed by someone other than its author**; they count on this host only after the deploy.
  - №M2: all SQL is in `src/storage`, and a test keeps it there (f9555ff).
  - №M4: `source remove` asks first and keeps the items with the same readers; `source test` makes a real check (0af9011).
  - №M5: memex can list, reuse or create its own IMAP subscription, off by default (`mail_manage_subscription`, 80000de). The live switch is a separate step in [SETUP.md](../../SETUP.md), still to do.
  - №M6: messages of a paused chat are kept and stored on resume, at most 500 per source; the chat page says so (87ef37b, schema 13).
  - №M19: a backup folder inside a Git checkout or a synced folder is refused (b4f20c3).
  - №M9.1, №M10, №M18: golden sets are scored through the real calls and each run is recorded (30b4f44, schema 14). Still to do: the first paid run (about $0.10), then thresholds for route and category from parf.
  - Also fixed: №D57 grants, an add that changed or named an item its caller may not see, "Review…" with tags, an alert when FileScan refuses memex its status.
- Open from that audit: №M23 waits for a measuring period; the №M0 report is unfinished; №M20 has no end record and needs parf's answer on the soak period.
- Next release, small items from W1's review of 2026-12-15: model use of enrichment and research is not recorded per principal, as №D57 asks; `token issue` accepts the role `none`; a granted agent sees the global job counts and the budget in status; scope and group changes are not in an agent's audit lines; `docs/cli.md` lacks the agent commands; the `pattern` of three admin forms loses its backslashes; `agent revoke --research` is ignored without a word. To decide first: does "Review…" follow the feed's period, may an agent with only `--research` read its own report, and does №M31 keep "any number".
- Search ranking (2026-12-16): the golden search set fell to MRR 0.681. Cause: the stored importance gives a lasting bonus to items ranked when new and to reports, worth about 15 places each. Fix assigned to W1 (`fix-search-importance`): relevance keeps only the demotions (untrusted, near copy, ignored), taken from the item as it is now. Measured on a copy: 0.789, no query worse. The rest of the drop from 0.884 is the growth of the base and about 0.05 not explained.
- Next release, found on 2026-12-16: the re-scan after a change of the secret patterns sets `updated_at` on every item, also when its text did not change (`Items.setScan`); the next message in an old Telegram chat could then be joined to a very old item.
- One run of the major test tier failed once after the summarize@3 merge and passed four times after; the failing test was not captured. Watch for it.
- Later, not scheduled: a live check of packed against single categorizing (about $0.015 for 200 items), and exact page text through #fetch `curl`, which needs an access decision by parf.

💬👾 Code for every outcome except №M6's chat choice, №M23 and №M20 is written, one directory per subsystem under `src/`, each with its own tests (100 tests pass). **Deployed 2026-12-02** (0.2, five agents on the runner; the v1→v7 migration ran on the live database, owners kept). Nothing below is ticked yet: an outcome is done when its whole acceptance holds **on this host**; the last column says what is still open.

| Outcome | Code | Tests | Still open for acceptance |
| --- | --- | --- | --- |
| №M1, №M2 | `src/core`, `src/storage` | 15 | deployed; restart and kill checks on the live host |
| №M3 | `src/secrets` | 6 | canary run over the live database, logs, backups |
| №M22, №M17 | `src/enrichment/worker.ts`, `src/models` | 12 | deployed; the wiki's first load ran 775 jobs, none failed, 0.075 USD. A pushed burst now waits for an estimate (it did not, the first time) |
| №M9.1, №M9.2 | `src/research` | 6 | deployed; a real research on a link ran 2026-12-02 (report with a cited page, 0.0011 USD), pages read through `#tinyfish` (setting `tinyfish`, on here, off by default); №M9.2 done with [№D51](DECISIONS.md#D51) on dev 9f3f969, not deployed yet |
| №M10 | `src/enrichment` | 7 | embedding model choice (`openai/text-embedding-3-small` assumed) |
| №M18 | `src/search` | 5 | golden set of 32 queries built and run on live (recall@10 1.0, MRR 0.884); thresholds agreed ([№Q103](RESOLVED.md#Q103): recall@10 ≥ 0.90, MRR ≥ 0.75) |
| №M4, №M5, №M7, №M8 | `src/connectors` | 13 | mail source live (catch-up every 15 min; read preamble fixed); wiki folder source live (194 files, external models yes, FileScan `confirms` subscription; its pages are found by search); a changed file arriving on its own |
| №M6 | `src/connectors/chat.ts` | in connectors | live: Telegram group (4 messages stored and found, 2026-12-02) and Slack channel (owner test post stored and found, 2026-12-04); [№Q92](RESOLVED.md#Q92) |
| №M11, №M12 | `src/access`, `src/api`, `src/bus` | 4 + 7 + 8 | real-bus jobs done; tokens for web and MCP not issued yet |
| №M13, №M16 | `src/cli`, `src/web/rss.ts` | 2 + web | CLI works for the owner (realm fix); feed token, desktop shortcut |
| №M14 | `src/mcp` | 3 | Claude Code lists the tools |
| №M15 | `src/web` (package `memex-web`) | 4 | on the runner, 127.0.0.1:7377 only; a web token |
| №M19 | `src/ops` | 2 | schedules held by #memex (done); first nightly backup and its check; install steps followed once |

**Shape** ([№D33](DECISIONS.md#D33)): a walking skeleton. Every subsystem keeps its MVP slice ([№D3](DECISIONS.md#D3)), and the order below is a path that works end to end from the skeleton on and is widened step by step. **No durations** ([№D36](DECISIONS.md#D36)): this is built by AI coding agents, the whole of it is a few days of work and the spike is a matter of hours; the order matters for early feedback and for catching a wrong hypothesis, not for the calendar.

IDs are **M0, M1, …**, never reused or renumbered ([№H19](DECISIONS.md#H19)). №M9 was split into №M9.1 and №M9.2 (written M9a and M9b before [№D35](DECISIONS.md#D35)); the worker and job queue were taken out of №M10 as №M22; the spike №M0 was added by [№D33](DECISIONS.md#D33). №M23 was added by [№D44](DECISIONS.md#D44). №M28 was split out of №M26 by parf on 2026-12-09. №M29 was added by parf on 2026-12-09. №M30 to №M34 were added by parf on 2026-12-09. №M38 to №M44 were added by parf on 2026-12-17. Next free ID: **M45**. For what is built now this file replaces the older plan's TODO (in the owner's wiki), which stays where it is; the [map](#where-the-older-tasks-went) at the end says where each of its tasks A.1 to F.6 went. Work after the MVP: [FUTURE.md](FUTURE.md), one page per subsystem.

Each outcome has **Builds** (what exists afterwards), **Includes** (what is inside the scope), **Acceptance** (how we know) and **Depends** (tasks and questions). No question blocks the start: [QUESTIONS.md](QUESTIONS.md#right-now) has nothing in "Right now" (two lines of №M0 still need parf to act, see there), and for every other question the stated hypothesis applies until parf answers.

## Suggested order

1. **Evidence:** №M0.
2. **Skeleton:** №M1 with №M2, then №M3.
3. **First real source:** №M7 (the wiki folder).
4. **Paid enrichment behind the daily limit:** №M22, №M17, №M9.1, №M10.
5. **Finding:** №M18 (hybrid search, golden set, per-item trace).
6. **Second connector, then the contract:** №M5, then №M4.
7. **Link and research:** №M8, №M9.2.
8. **Seeing it:** №M15, then №M26 after Web Research is complete (№M25 done, [DONE.md](DONE.md#M25)).
9. **The rest of the slices:** №M6, №M11, №M12, №M14, №M13, №M16, №M19.
10. **Buffers re-thought from the numbers:** №M23.
11. **Proof:** №M20.
12. Around the plan, independent of the build: №M21 (done, [DONE.md](DONE.md#M21)).

## Evidence

- [ ] M0 A spike that replaces guesses with recorded evidence <a id="M0"></a>
  - Builds: nothing that is kept as code. One page of evidence in [reports/](reports/m0-evidence-20261202.md.dist): what was tried, the result, the date, and the bus message IDs (kept in the git-ignored full report; the public one has the results only)
  - Includes, each tried for real:
    - an embedded PostgreSQL on this host: vectors, full text and a job queue in one database, under several workers at once; if it fails, the same with the fallback of [№Q45](QUESTIONS.md#Q45)
    - one embedding call through `#ai@<host>`, and whether an embedding model is configured there
    - whether one Jev request can answer route, category and tags together ([№H43](DECISIONS.md#H43))
    - delivery into a connector agent's inbox ([№D45](DECISIONS.md#D45)): a mail forwarded to `#memex/mail.in@<host>`, taken and stored; and for folders, once ticket T-58 exists ([№Q101](RESOLVED.md#Q101)), FileScan delivering to `#memex/folder.in` and resending until confirmed, tried on `#filescan/memex` as a second subscriber next to RAG
    - mail: one forward looked at (a warning line, then the raw mail); one mail above 256 KiB, which is not forwarded, found by catch-up and fetched in parts; one catch-up by date window
    - one Slack forward and one Telegram forward looked at (text only; edits and removals are not forwarded), and what each replays after downtime
    - whether an online (searching) model works through `#ai`, for research on a bare topic ([№Q98](RESOLVED.md#Q98), [№H52](DECISIONS.md#H52))
    - `#fetch`, enabled by the Agent Bus team on memex's request: one page fetched, one refused address, and a second fetch of the same page with the conditional headers ([№D38](DECISIONS.md#D38))
    - one executor that serves itself with several processes sharing an inbox: a job sent with its id as topic, the result taken on the same topic, a call to `#ai` from inside it, and what a killed process loses ([№H61](DECISIONS.md#H61))
    - the numbers behind the buffer sizes ([№D44](DECISIONS.md#D44), [№H62](DECISIONS.md#H62)), on test channels: the daemon's memory per queued message at several message sizes; what each upstream does when its connector agent's inbox is full (IMAP, FileScan, and a chat agent: dropped and counted, or sent again, and how soon); how long a full queue takes to drain; how many messages an executor handles per process and per pool before `#ai` or the runner becomes the limit; what a bus restart inside the one-minute write window loses
  - Acceptance: every line above has a recorded result with its evidence; [№Q45](QUESTIONS.md#Q45) and [№Q89](QUESTIONS.md#Q89) are answered from it, with parf's confirmation; every statement in this plan marked "to verify in №M0" is confirmed, or corrected on its page
  - Depends: no other outcome. Host configuration it needs (enable `#fetch`, a test executor record) is asked of the Agent Bus team with exact record names and sizes ([Bus.md](Bus.md#built-on-agent-bus)). The folder line waits for the Agent Bus ticket T-58; the others do not
  - Home: [README.md](README.md#the-journeys-end-to-end)

## Skeleton

- [ ] M1 The walking skeleton: add a note, find it again <a id="M1"></a>
  - Builds: the agent `#memex@<host>`, served by the Agent Bus runner from the checkout as one process; the repository layout by subsystem and connector; the item model of [Core.md](Core.md); the note connector; add (a note) and full-text search from the CLI and over the bus; one admin token; an owner on every item and the visibility filter in the single read function
  - Includes: answers to "what can you do" and the status question; the redacting logger; the secret scanner before every commit; the cheap hidden-item test (an item of a second, test-only user)
  - Acceptance: a note added from the CLI and one added by a bus message are each found by a word from their text, in the CLI and over the bus; the agent comes back after being killed and after a restart of the Agent Bus runner; a second start changes nothing; the test-only user's item is not found, not counted and not shown; a wrong token is refused; a commit that contains a planted canary value is refused
  - Depends: №M0, №M2; **[№Q102](RESOLVED.md#Q102)** (where the database may be written); №Q4, №Q19, №Q81, №Q84
  - Home: [Core.md](Core.md), [Bus.md](Bus.md), [Cli.md](Cli.md), [Access.md](Access.md)
- [ ] M2 One database behind one data-access layer <a id="M2"></a>
  - Builds: storage for the skeleton's part of "Database" in [Data.md](Data.md): items, append-only originals, source keys, jobs, owner and visibility; it grows with each later outcome
  - Includes: structure upgrades; the full-text index; an item and its first jobs written in one step ([№H28](DECISIONS.md#H28)); the single read function; removing one item everywhere
  - Acceptance: a fresh start creates the database and a second changes nothing; the same source key stored twice leaves one item; an update adds an original and alters none; a stop between "item written" and "job written" cannot be produced; no subsystem other than storage touches the database
  - Depends: №M0 for the engine ([№Q45](QUESTIONS.md#Q45)) and for where vectors live ([№Q89](QUESTIONS.md#Q89)); №Q20, №Q39
  - Home: [Storage.md](Storage.md)
- [ ] M3 Secrets: inventory checked, rules enforced, proof by canary <a id="M3"></a>
  - Builds: the inventory of [Secrets.md](Secrets.md) checked against the real holders, each secret with a concrete place; settings validation that rejects value-shaped strings; the default exclude list; the scan of arriving text with its masked derived text, quarantine and pattern version; the purge operation
  - Includes: asking the Agent Bus team to lower the bound of `#memex/mail.in` to 250 ([№H62](DECISIONS.md#H62)) and to narrow its allow list to `#imap/<account>` only, since `@owner` lets every AI session parf owns drain the mail inbox ([№H63](DECISIONS.md#H63)); the list of catalog rows that are missing (the memex bus token, `OPENROUTER_API_KEY`, the `IMAP_*` names, the `SLACK_*` names, `TELEGRAM_BOT_TOKEN`, memex tokens), handed to the coordinating session, which writes the catalog; clearing up where the Voyage key is (the catalog names an agent that is not in the agent listing; was [№Q93](QUESTIONS.md#later)) and having its row corrected; recording where the Agent Bus runner keeps the agent's token; finding out how long the bus keeps delivered messages
  - Acceptance: every credential the MVP depends on has a row with holder and place; a canary value in an added note is masked in the body, the full-text index and what is shown, the original is unchanged and the item is held back; the canary setting is rejected; the canary is found nowhere unmasked in the logs or in what memex sent over the bus; a purged item is gone from items, originals, derived texts, full text, jobs and usage references; changing the patterns starts a re-scan that costs nothing; no real secret value was read for any of this. The folder, mail and backup parts of the canary check are repeated in №M7, №M5 and №M20
  - Depends: №M1; [№Q95](QUESTIONS.md#Q95)
  - Home: [Secrets.md](Secrets.md)

## First real source

- [ ] M7 The wiki folder stays in step <a id="M7"></a>
  - Builds: the folder connector agent `#memex/folder.in`, whose inbox memex drains; the folder connector on a FileScan instance; the first source, the wiki
  - Includes: large files through FileScan's temporary store, with the expired case; front matter and wikilinks for Markdown; the exclude list on both sides; the estimate for a first load, recorded now and acted on when paid enrichers exist (№M10)
  - Acceptance: connecting the wiki folder gives one item per Markdown file, with nothing from the wiki's secrets directory and nothing matching the exclude list even when the FileScan side lets it through (a planted canary file); every item is found by full-text search; connecting again changes nothing; an edited file updates its item and adds an original; a removed file archives its item; a file change is confirmed to FileScan only after its item is stored, shown by stopping memex in between; the existing RAG subscription of `#filescan/memex` is unaffected
  - Depends: №M0, №M1, №M3; the Agent Bus ticket T-58 (FileScan delivers to an agent that confirms; [№Q101](RESOLVED.md#Q101)), which blocks this outcome; [№Q91](QUESTIONS.md#Q91), [№Q92](RESOLVED.md#Q92), №Q76, №Q77
  - Home: [Connectors.md](Connectors.md), [Bus.md](Bus.md)

  - Status (CTO, 2026-12-09): acceptance tests for every clause (W1, in review). Found and fixed: a change FileScan sent was confirmed even when storing it failed, so the file was lost for good; a file renamed into an excluded path stayed searchable; a paused folder source dropped changes (it now answers an error, so FileScan sends again after the pause). Also fixed (W5, on dev): a renamed page with the same text was lost, a page restored with the same text stayed archived, and deleting one of two identical files hid the other. Live finding: FileScan's mass-delete guard held 56 deletes of the wiki; memex now checks FileScan's status every hour, shows a paused guard on the status page and asks the owner once (on dev). Not built: asking FileScan to scan again after an expired large file.
## Paid enrichment behind the daily limit

- [ ] M22 The worker and the job queue <a id="M22"></a>
  - Builds: the worker that takes jobs from the job queue in the database with a lease, runs independent jobs at the same time, retries with a growing delay, parks a job after a fixed number of attempts, coalesces jobs for the same item and step, and lets a job wait for a stated reason and resume (the first such reason, the daily limit, arrives with №M17) ([№H42](DECISIONS.md#H42)); the free enrichers that need no model (dedup by hash) start at ingest ([№H43](DECISIONS.md#H43))
  - Includes: a ready library where the engine has one, instead of a queue written here
  - Acceptance: a job written with its item is always picked up, also after a stop in between; a job whose worker died is taken again after its lease ends and its result is written once; a failing job is retried, then parked and shown in the status, and does not block another; ten changes of one file in a row end in one enrichment, not ten
  - Depends: №M2; №Q83
  - Home: [Enrichment.md](Enrichment.md)
- [ ] M17 One door to models, with a meter and a gate <a id="M17"></a>
  - Builds: the way out to `#ai`; versioned instructions; the usage record for model calls and fetches, with bus message IDs; the daily limit with reserve and settle ([№H47](DECISIONS.md#H47)); the check "external models allowed and item trusted" before every call ([№H34](DECISIONS.md#H34)); validation of what a model returns ([№H48](DECISIONS.md#H48)); cutting to the model-input cap
  - Acceptance: every model call made by memex appears in the usage record with purpose and cost and without text; with the limit set to zero no call leaves memex and the work waits with a clear reason, then resumes when the limit is raised; twenty jobs started together with money for five end with five calls; an item from a source with external models off causes no call; a model answer outside the allowed values is rejected and the job retried; an over-long text is cut and the result says so
  - Depends: №M0, №M1, №M2, №M22; [№Q89](QUESTIONS.md#Q89)
  - Home: [Models.md](Models.md)
- [ ] M9.1 AI Research Assistant: pre-classification <a id="M9.1"></a>
  - Builds: pre-classification (triage) with Jev through `#ai` as a retried job; the route on each item; research suggestions; changing a route by hand, which then sticks ([№H50](DECISIONS.md#H50))
  - Includes: labels and instructions as settings; the research marker, found without a model; the rule for when a research run may start and the right to start one ([№H25](DECISIONS.md#H25)); the golden set of about 50 items with their expected route ([№H49](DECISIONS.md#H49))
  - Acceptance (on a source that accepts research and allows external models, unless said otherwise): the golden set reaches the agreed score, which is recorded; a plain note is routed as content; an add marked as research from a principal without the right to start research leaves a suggestion (shown here with the right switched off for the test; per-client tokens arrive in №M11, where the case is repeated); an item in which the word "research" merely appears leaves at most a suggestion; an untrusted item costs no Jev call; an item from a source with external models off gets no Jev call and is routed as content; a Jev failure is retried and the item is not lost; items made by a research run get no Jev call. The mail case (the marker in a mail from parf) is checked in №M5
  - Depends: №M17, №M22; [№Q96](QUESTIONS.md#Q96), [№Q97](RESOLVED.md#Q97)
  - Home: [Research.md](Research.md)
- [ ] M10 Enrichment runs on every item <a id="M10"></a>
  - Builds: the enrichers summarize, categorize, embed and dedup, with the fewest paid calls per item ([№H43](DECISIONS.md#H43)); chunked vectors tagged with their model ([№H41](DECISIONS.md#H41)); results that say what made them ([№H50](DECISIONS.md#H50)); guarded paid work ([№H24](DECISIONS.md#H24)). The link and rank enrichers follow with №M18
  - Acceptance: a new item is usable at once and gains its results one by one; an enricher made to fail leaves the others and the item untouched; an exact copy is marked as a duplicate without a paid call; the first load of the wiki folder shows an estimate and does nothing paid until confirmed, and the money spent afterwards is within a stated margin of the estimate; a re-run skips an item whose input hash did not change; a category corrected by hand survives a re-run; an untrusted item gets no paid enricher and is still found by keywords; the golden set's categories reach the agreed score
  - Depends: №M7, №M17, №M22, №M9.1 for the route; №Q50, №Q52, №Q53, №Q73
  - Home: [Enrichment.md](Enrichment.md)

## Finding

- [ ] M18 Hybrid search, measured, and an item that explains itself <a id="M18"></a>
  - Builds: keyword and vector results merged by rank with the visibility filter inside both queries ([№H44](DECISIONS.md#H44)); filters; "similar"; the feed query; the link and rank enrichers; the golden set of about 30 queries ([№H49](DECISIONS.md#H49)); the trace of one item ([№H55](DECISIONS.md#H55))
  - Acceptance: the golden set reaches the agreed score and the score is recorded on every change of model or weights; a query in other words than the item's own finds it; every filter narrows as named; a duplicate ranks below its original; two named wiki pages that link to each other show each other as related; nothing the asking principal may not see is returned, counted or used as "similar"; an item without vectors is still found by its words; the trace of one item shows its events, jobs, model calls with their bus message IDs, and its cost
  - Depends: №M2, №M10, №M17 (query vectors)
  - Home: [Search.md](Search.md), [Enrichment.md](Enrichment.md), [Ops.md](Ops.md)

## Second connector, then the contract

- [ ] M5 Mail arrives by itself <a id="M5"></a>
  - Builds: the mail connector on an `#imap/*` agent: subscription created by `#memex` itself ([№H63](DECISIONS.md#H63)), catch-up from the saved position on an Agent Bus schedule, the key by mailbox, folder validity and message number ([№H40](DECISIONS.md#H40)), the accept-from patterns set on the IMAP subscription, where the filter runs ([№D49](DECISIONS.md#D49); Agent Bus ticket T-60; until it is live, the subscription's existing filter over sender and subject as a stopgap), mail above 256 KiB fetched in parts, the "read" mark after storing, the recorded upstream audience ([№H57](DECISIONS.md#H57))
  - Includes: the reply owed to the session that asked for the mail import (route in Deploy.md) saying what was set up; a fixture set of mails for the cases below
  - Acceptance: the test mail waiting in folder `wiki` is stored once; a new mail from parf is an item without help; a mail sent while memex was stopped appears after the next start, also when another reader had marked it read; a mail moved to another folder does not become a second item; a backlog found at catch-up is stored and its enrichment waits for a confirmed estimate; a mail from a sender outside the subscription's filter never reaches memex; every mail that does is trusted, with no SPF or DKIM check and no sender list in memex (a forged From is accepted by design, [№D48](DECISIONS.md#D48), [№D49](DECISIONS.md#D49)); a mail above 256 KiB becomes an item with its full text; a mail from parf with the research marker leaves a research request ready to run; a canary value in a test mail is masked and the item held back
  - Depends: №M0, №M10; the Agent Bus ticket T-60 for accept-from (not blocking: the stopgap filter works today); [№Q92](RESOLVED.md#Q92), №Q9, №Q10, №Q6
  - Home: [Connectors.md](Connectors.md)
- [ ] M4 The connector contract, drawn from two connectors <a id="M4"></a>
  - Builds: the contract of [Connectors.md](Connectors.md), extracted from the folder and mail connectors once both work ([№H53](DECISIONS.md#H53)); sources with their own settings, state with a format version ([№H58](DECISIONS.md#H58)), pause, test and reset of position; the sources operations of the API
  - Acceptance: both connectors pass the same contract tests; a source is added, tested, paused and removed without touching ingest; a failing source does not stop another; the same arrival twice gives one item; an update with unchanged content starts no paid work; nothing reaches ingest except through a source; ingest contains no knowledge of any upstream
  - Depends: №M5, №M7; №Q74, №Q7
  - Home: [Ingest.md](Ingest.md), [Connectors.md](Connectors.md)

## Link and research

- [ ] M8 A link can be added from anywhere <a id="M8"></a>
  - Builds: the link connector with guarded fetching ([№H32](DECISIONS.md#H32)) and its internal "fetch this address into an item" operation; one link source and one note source, with the surface recorded on the item
  - Acceptance: a link added from each surface that exists gives one item with readable text and the kept original; the same link twice, and the same page under a tracking variant of its address, give one item and one fetch ([№H45](DECISIONS.md#H45)); a page that cannot be fetched gives an item that says so, after the agreed retries; an address in a private, loopback, link-local or tailnet range is refused, also when reached through a redirect or through a name that resolves differently the second time; every fetch appears in the usage record
  - Depends: №M4, №M17; `#fetch` enabled ([Bus.md](Bus.md#built-on-agent-bus)); №Q86
  - Home: [Connectors.md](Connectors.md)
## Seeing it

- [ ] M15 The web surface <a id="M15"></a>
  - Builds: first the Feed and Item screens; then Search, Add, To confirm, Sources with the add-a-source form, Status
  - Acceptance: parf can follow each journey that exists by then in the browser from arrival to enriched item (the chat journey is added with №M6); a source is added through the form, test step included, without editing a file, and the form asked "external models allowed?"; read, unread and starred work and survive a reload; a fetched page cannot load remote content or run script; a request without a session is refused also from the local machine; a write sent from another site's page is refused
  - Depends: №M4, №M8, №M9.2, №M18, and the skeleton's access of №M1; №Q30, №Q38
  - Home: [Web.md](Web.md)

  - Status (CTO, 2026-12-09): acceptance tests on dev b3e1ebf for every clause, including a forged-origin write refused, no session refused from the local machine, and a hostile page shown inert and sandboxed. Open: parf's own walk through the journeys on live.
## The rest of the slices

- [ ] M6 Chat messages arrive by themselves <a id="M6"></a>
  - Builds: the chat connector for Telegram and Slack through their upstream agents, on the contract of №M4
  - Acceptance: a message in the agreed chat is stored once with its author and a way back to it; a message elsewhere is not taken; an edit or a removal upstream changes nothing in memex, because the chat agents do not forward them, and the connector's page says so; what cannot be caught up after downtime is written on the connector's page, not hidden
  - Depends: №M0, №M4; №Q12, [№Q92](RESOLVED.md#Q92)
  - Home: [Connectors.md](Connectors.md)
  - Closed in dev (CTO, 2026-12-16): a chat message forwarded while its source is paused is kept and stored on resume; before, it was dropped.
- [ ] M11 Principals, scopes and tokens <a id="M11"></a>
  - Builds: on top of the skeleton's owner, filter and admin token: a principal with role and scope for every bus agent and token client; one token per client with fixed rights ([№H30](DECISIONS.md#H30), [№H54](DECISIONS.md#H54))
  - Acceptance: a newly made AI-client token sees nothing private until its scope is widened, and is refused every admin operation; a syndication token reads its feed and nothing else; an upstream agent can deliver to its source and nothing else; a "research this" from a client token without the right to start research leaves a suggestion and opens no run; the hidden-item test of №M1 still passes on search, feed, counts, similar and related items
  - Depends: №M1; №Q40, №Q67, №Q17, №Q37
  - Home: [Access.md](Access.md)
  - Status (CTO, 2026-12-09): every clause has a test (dev 3534fc0). Found and fixed: an upstream connector agent could send commands to memex itself (add, search, research suggestions); it is now refused every command, while its deliveries still land.
- [ ] M28 Groups of principals <a id="M28"></a>
  - Builds: groups of principals and sharing an item or a source with a group: the data model, the access rules for what a member sees through a group, and the web page `/groups` ([WebPages.md](WebPages.md#groups-planned))
  - Acceptance: a member sees what is shared with the group and nothing else of the owner's; leaving a group removes that view; the hidden-item tests of №M1 and №M11 extend to groups on search, feed, counts, similar and related items; only the admin creates groups and changes their members
  - Depends: №M11. Split out of [№M26](DONE.md#M26) by parf, 2026-12-09
  - Home: [Access.md](Access.md)
  - Status (CTO, 2026-12-09): built by W3 and approved by `#mx/review` ([№D52](DECISIONS.md#D52)); every visibility path has a test for a member, a non-member and a removed member; deployed to live that evening (schema 9).
- [ ] M29 Ranking from the reader's votes <a id="M29"></a>
  - parf (2026-12-09): "Thumbs Up - Upvote; / Thumbs down - Demote / Star - add to favorites (acts as upvote)". And: "Demote - lower ranking (~= show last)". And: "Votes - per document; Stars are personal". And: "starred is also a filter".
  - Builds: thumbs up and thumbs down on an item, kept on the document, so they rank it the same for everyone (one vote per person, which they can change); stars stay personal, like read, and a star also counts as that person's upvote on the document; the votes feed the item's rank, so they change the "important" order of the feed and the search order; a "starred" filter that shows only the signed-in person's own starred items, in the feed (which has one today) and in search; the buttons on the item page and in lists
  - Acceptance: an upvoted or starred item ranks above an otherwise equal item; a thumbs-down item is shown after every item that is not demoted, in the feed and in search results, but is still found and not hidden; a vote can be taken back; a vote changes the order for everyone who can see the document, while a star is seen only by the person who set it; the golden search set still reaches its scores ([№M18](#M18))
  - Depends: №M18 (rank enricher), №M26 (web pages)
  - Home: [Search.md](Search.md), [Web.md](Web.md)
  - Status (CTO, 2026-12-09): built and approved (backend W1, web W2) and deployed to live that evening (schema 8). A vote belongs to the user, as a star does; a star counts as that user's upvote unless they voted down; a demoted item goes last in search and in both feed orders; votes are applied when results are read. Existing stars count as upvotes since the deploy.
- [ ] M30 An item's category is a list with weights <a id="M30"></a>
  - parf (2026-12-09, through CEO): an item's category is a list with weights, as the model returns it; "never store a category with weight < 0.30"; the weight shows as a small filled circle on each category chip, with the percentage on hover.
  - Builds: the list `[{category, weight}]` sorted by weight, from the model's probabilities ([№D53](DECISIONS.md#D53)); the category filter and facet counts match an item when the category is in its list; existing items are filled in from their stored scores, with no model calls; chips with a filled circle (CSS classes, no inline style) and "software, 72% confidence" as tooltip and label.
  - Acceptance: no stored weight below 0.30; an item with software 0.72 and ai 0.31 is found under both; a person's choice survives a new triage; the backfill makes no model call and can run twice; the old single `category` field stays for the CLI and MCP.
  - Status (CTO, 2026-12-09): design by W5 approved; build by W1, gated review.
  - Depends: №M10. Home: [Enrichment.md](Enrichment.md)
- [ ] M31 Suggest categories for what has none, and categorize again <a id="M31"></a>
  - parf (2026-12-09, through CEO): a manual "review uncategorized, suggest categories" flow, important at launch when there are no categories yet; and a standalone admin action "Re-categorize". "Jev is pretty cheap and very fast": keep it light.
  - Builds: a "Suggest categories" action on the categories page and in To confirm, and `memex categories suggest`, showing how many items have no category; up to about 300 such items, AI title and summary only, only from sources that allow external models, with the cost shown before the call; one model call through `#ai` with a versioned instruction proposing 3 to 10 new categories (name, description, example items, estimated count) and optional renames or merges, checked before use; a proposals page where each can be edited, accepted or rejected, accepted ones joining the stored category list; then categorizing the affected items again. Re-categorize: all items, only uncategorized ones, or one source or category; the button shows the count and cost and runs on one click, asking first only above the day's remaining budget or a set cap; parallel model calls with memex's own limit (default 8); progress shown; it can be stopped; items whose category a person chose are skipped; results are №M30 lists; `memex categories recategorize [--uncategorized|--source s|--category c]`; admin only.
  - Acceptance: no item from a source without external models is sent; no spend on suggestions before the owner's Go; proposals are idempotent; categorizing again stays within its estimate.
  - Not possible now: batch model calls, because OpenRouter's batch API does not take decision requests (Agent Bus, 2026-12-09); revisited if it does.
  - Spike done on 2026-12-09 (run by the CEO as operator, because a bus agent cannot be given read access in memex; report in the CEO's working notes, item ids and numbers only, item texts deleted). Result and parf's decision: [№D55](DECISIONS.md#D55), packed calls of 20 items for bulk runs. A known gap: memex has no way to grant a bus agent read access to private items; only token holders become principals.
  - parf (2026-12-09, through CEO), added to this outcome: review a chosen number of items under the current feed filters. A "Review…" action on the feed (and `--filter '<feed query>' --limit N` in the CLI) takes the current filters (search words, category including Uncategorized, source, kind, route, tag, unread, starred, order) and a count of 25, 50, 100, 200 or any number, default 50, newest first or in the current order. It either re-categorizes those items or suggests categories from them, with the same "up to $x" estimate and the $1 one-click rule; items from sources without external models are left out and counted; a person's pick never changes. Suggest gets an expansion mode: given the categories and their counts, it proposes splits of any category holding more than about 30% of items, with names, descriptions and example items, and merges; accepting a split re-categorizes only that category's items, under the same estimate rule.
  - Depends: №M30. Home: [Enrichment.md](Enrichment.md)
- [ ] M32 A summary adds to its title <a id="M32"></a>
  - parf (2026-12-09, through CEO): cards show the summary right under the title and they are often almost the same; "the summary must EXPAND on the title, never restate it".
  - Builds: version 2 of the summarize instruction (the title says what the item is; the summary adds the key facts, numbers, names, dates, the conclusion or decision and why it matters; never repeats the title; empty when there is nothing beyond the title; same 400-character limit, language and shape; two or three examples); a check in code that drops a summary that is a near-copy of its title (keeping the rest if it says something); the web shows the snippet or the start of the text when the summary is empty; old summaries are made again through the normal estimate and the owner's Go, after a sample of 20 is shown to the owner.
  - Acceptance: a near-copy summary is dropped; the instruction version is 2; an empty summary never shows a repeated line.
  - Depends: №M10. Home: [Enrichment.md](Enrichment.md)
- [ ] M33 Tags you can count and filter by <a id="M33"></a>
  - parf (2026-12-09, through CEO): tag counts, and the top and new tags in the feed's left panel after Category.
  - Builds: tags (the summary's `tags`) normalised at write and once at start without model calls (lowercase, trimmed, spaces and hyphens collapsed); a `tag` filter, repeatable, all must match, on the feed, search and every tag chip (card, item page), keeping the other filters; two panel sections after Category, counted with the same rules as the other filters (search words, the other filters, who may see the item, archived left out): **Top tags**, the most used among items of the last 3 months, 10 shown and "Show more" up to 50, and **New tags**, first seen in the last 2 weeks and not among the top 10, newest first, 10 shown and "Show more" up to 50; a `/tags` page with every tag, its count and the date first seen, sorted by count, name or newest, with a search box; an index so counting stays fast at 10,000 items.
  - Acceptance: a tag counted in the panel is never from an item the reader may not see; the same tag written in two spellings counts once; a tag link keeps the other filters; counting 10,000 items takes under a second.
  - Later, not now: renaming and merging tags from the admin settings.
  - Depends: №M30, №M26. Home: [WebFunctionality.md](WebFunctionality.md)
- [ ] M34 A dense list view, and "Important" ranked like Hacker News <a id="M34"></a>
  - parf (2026-12-09, through CEO): a Hacker News style view of the feed as an alternative to the cards.
  - Builds: a Cards or List switch at the right end of the feed's top row, remembered per browser, with `?view=list` and the shortcut "v". A list row has no summary: line one is the rank, an up-vote arrow, the title and the address's domain; line two, small and grey, the points, the source, the age, the category, up to two tags, the number of sources or related items, and "hide" (archive, admin). Unread titles are blue, read ones in the normal colour; keyboard shortcuts work on rows; about 30 rows fit a screen; the pager, the left panel and the top row stay as they are. "Important" in both views ranks by (points − the demote penalty) / (age in hours + 2)^1.8, where points are up-votes plus the reader's own star (№M29) and a down-voted item goes last; "Newest" stays by date.
  - Acceptance: the switch keeps every filter; a row's up-vote is the same vote as on a card; the ranking puts a newer item with the same points above an older one.
  - Depends: №M26, №M29. Home: [WebFunctionality.md](WebFunctionality.md)
- [ ] M12 One set of operations, mirrored on the bus <a id="M12"></a>
  - Builds: the full operation list of [Api.md](Api.md) with the principals allowed for each; the whole bus surface
  - Acceptance: the same request through the bus and through the local endpoint gives the same result and the same refusals; a request that came over the bus is answered on its return route; no admin operation can be reached by an agent; an error answer carries no item content
  - Depends: №M4, №M11, №M18; №Q17, №Q37
  - Home: [Api.md](Api.md), [Bus.md](Bus.md)
  - Status (CTO, 2026-12-09): parity tests on dev ff64578: reads, writes and refusals through the bus and through the local endpoint give the same results for admin, client and agent; every admin-only operation is refused to the others through both; no error answer carries item text. The reply on the return route is the SDK's and is not covered by these tests.
- [x] M27 Support bare local Agent Bus names <a id="M27"></a>
  - Start the core, web, and three executors under either local spelling. Handle both spellings in connector and Telegram reply routing, the web relay, executor jobs and replies, and saved principal grants. Keep foreign-realm identities distinct.
  - Default the CLI to `#memex` and keep `MEMEX_CORE` as an override. Reconcile existing schedules without creating duplicate firings. Confirm the runner still opens the existing work and data directories and provides valid credentials.
  - Verify startup and a read-only smoke test with both naming formats before requesting the cutover. Cover mail, folder and chat ingest, owner replies, the web relay, and job results in tests.
  - Agent Bus is holding Memex and its upstream senders on their qualified names until a compatible build is deployed and verified. The cutover depends on the SDK release that compares both spellings of a local record and coordination with the Agent Bus team.
  - Status (CTO, 2026-12-09): the memex side (W1, c89c11f) is approved by `#mx/review` and integrated on dev at 8ba537c. Both spellings are accepted everywhere names are compared, a foreign realm stays distinct, grants try the arrival spelling first, schedules are reconciled by identity, firings come only from the local `#bus`, and a bare start with no realm reported by the daemon exits. Case folding is confirmed by the Agent Bus team (2026-12-09): the daemon lowercases every name before storing or resolving it, and daemon 1.1.9, deployed that day, pairs bare and `@realm` names. The Agent Bus team also confirmed that a message's `from` is always the registered spelling (so memex's own-echo check holds) and that schedules resolve bare names like sends. The unreleased client (1.1.8 and later) checks the expected name through the daemon; memex has no workaround to remove, so the bump is the version, `bun install`, `bun run build:web` and two tests. **Done 2026-12-09:** SDK `ai-agent-bus-sdk` 1.1.9 published, reviewed and deployed; it accepts the other own-realm spelling through the daemon's lookup. **Cutover:** the Agent Bus team runs its bare-name migration for memex's records, credentials, allow entries and schedules on 2026-12-10 in the owner's daemon-restart window; then the five runner `name` entries change to bare, one restart each, per the cutover runbook. **Open:** (2) a live start and a read-only smoke test with both formats; (3) after deploy, `bun run build:web`, or `#memex/web` keeps the old check. Follow-ups done: `/users` shows grant rows that name one local identity in both spellings (M26 T4); a job result is accepted only from the executor the job went to (dev 0b265b4).
- [ ] M14 Tools for AI clients <a id="M14"></a>
  - Builds: the MCP slice of [Mcp.md](Mcp.md)
  - Acceptance: Claude Code lists the five tools; adding a link and finding it again works from a session once its scope allows; the same call through MCP and through the bus gives the same result; no tool performs an admin operation
  - Depends: №M12; №Q26
  - Home: [Mcp.md](Mcp.md)
  - Status (CTO, 2026-12-09): acceptance tests on dev 38f99d5: the five tools listed over stdio, add then find after the scope is widened, the same data through MCP and the bus, no admin operation reachable through any tool. Open: the check in a real Claude Code session; the setting "which tools are offered" is being added (W5).
- [ ] M13 The whole memex command <a id="M13"></a>
  - Builds: what the CLI slice of [Cli.md](Cli.md) still lacks after the skeleton
  - Acceptance: a source can be added, tested and paused, a link added, research asked for and confirmed, an estimate confirmed, an item found, traced and purged, all from the terminal and without the command opening the database
  - Depends: №M12
  - Home: [Cli.md](Cli.md)
  - Status (CTO, 2026-12-09): every acceptance clause has a command and a test that drives it through the core, plus a check that the command never opens the database (dev 27c328e). The audit found and fixed a broken `memex usage` (SQL syntax); live gets it with the next deploy.
- [ ] M16 Private syndication and desktop capture <a id="M16"></a>
  - Builds: the syndication feed of [Syndication.md](Syndication.md); the desktop capture command of [Desktop.md](Desktop.md)
  - Acceptance: a reader with the syndication token shows the newest items and without one is refused; that token opens nothing else; desktop capture, bound to a shortcut, turns the clipboard's link into an item
  - Depends: №M11, №M12, №M13
  - Home: [Syndication.md](Syndication.md), [Desktop.md](Desktop.md)
  - Status (CTO, 2026-12-09): every clause has a test (dev b4b4c8f). Fixed: feed-only and capture tokens could sign in to the web screens; the feed showed the item title instead of the AI title; a capture link with research left no suggestion. Desktop capture now uses the local endpoint with a capture token when one is set (dev c17d2e4).
- [ ] M19 Backup, status and audit <a id="M19"></a>
  - Builds: the ops slice of [Ops.md](Ops.md)
  - Acceptance: a restore from the latest backup into an empty place gives a working memex with the same number of items, and the scheduled check reports that count in the status ([№H56](DECISIONS.md#H56)); backups are readable by their user only and lie in no Git or synced folder; the status shows a paused source, a parked job and each source's "external models allowed" answer; an admin operation appears in the audit log; the install steps were followed once from a clean checkout
  - Depends: №M2, №M12; №Q8
  - Home: [Ops.md](Ops.md)

  - Status (CTO, 2026-12-09): [SETUP.md](../../SETUP.md) was followed from a clean clone by W5: install, build and tests work, and the gaps found are fixed (dev a16ca3b). Registration and the runner steps need the live bus and are not yet followed once.
- [x] M36 IDEAs in the web interface, added by hand <a id="M36"></a>
  [№D58](DECISIONS.md#D58), background in [future/Idea.md](future/Idea.md).
  - Status (CTO, 2026-12-16): live (43e00e6, schema 15). Suggestions have their own page, `/ideas/suggestions` ("Suggested documents"), not Proposals. Only the owner signed in as a person with the admin role can use IDEAs. Open: parf's look at the signed-in web (a quote selected across bold text, the panel, 2Y).
  - **An IDEA is** a topic narrower than a category and cutting across categories, with a name one can grep (parf, 2026-12-16), not a general sentence. It may have many documents; set no upper limit. Stored: name, other names, one-sentence meaning, documents with quotes. An IDEA may lie inside one wider IDEA (one level is enough); the wider one counts and shows the documents of both. Search and the matching of documents use every name, word for word, before any vector; a hit is only a suggestion, because fewer than half were right in the trial.
  - **Panel:** the same two sections as tags, "Top ideas" and "New ideas", next to them. No section while there are no IDEAs.
  - **Period:** parf, 2026-12-16: "Для ideas - те же + more time frames up to unlim". The viewer picks it in the section from the list the feed already has (`src/core/scope.ts`: 1 week to 1 year, all time), with 2 and 5 years added for IDEAs only (💡 CEO): the feed's own menu does not offer them, but the feed accepts them, shows the active period and has a way back to the normal ones. A period counts by the day an item arrived in memex, as the feed does (💡 CEO, 2026-12-16); the true date of a document is a separate later task for both. A click on an IDEA opens the feed at the same period, not at the feed's usual 2 weeks, so the count and the list agree. Top starts at all time, New at 3 months (💡); the choice is remembered per browser. The `/ideas` page has the same periods. Tags keep their fixed 3 months and 2 weeks.
  - **Filter:** a click filters the feed over all dates. It combines with category, tags and search as tags do. An item shows its IDEAs, visibly different from tags.
  - **Page `/ideas`:** every final IDEA with its sentence, number of items, first and last date (labelled "added", as they are arrival dates), sorted by count, name or newest, like `/tags`. One IDEA's page shows its items with their quotes.
  - **By hand:** "+ IDEA" on an item, with selected text as the quote, and `mmx idea "…"` with `--item`, `--quote` and `--meaning`; the web form has the same fields. The meaning is optional and no model writes it. Any name may be typed; memex only says when no document has it. Final at once. Rename, other names, nest, join two, remove an item, archive. A join can be undone: the names and documents of the joined IDEA stay its own and are read through it, and a document in both counts once.
  - **Suggestions:** a review list with checkboxes in Proposals, for matching items of an IDEA now and for automatic IDEAs later. Nothing suggested appears in the feed, the panel or search before it is accepted; a rejection is remembered.
  - **Matching:** free only: every name word for word, then the vectors already stored. The best matches come first and nothing is ticked in advance. Word forms are not matched; other names cover them. The paid check of matches belongs to №M37.
  - **Access:** counts, quotes and dates cover only the items the viewer may see. An IDEA is private to its owner, with no sharing screen in this version (💡 CEO, idea-q6; parf may change it).
  - **Tables (schema 15):** `ideas` (owner, name, meaning, state: seed, suggested, final, rejected, archived; origin: person or model; parent; merged into), `idea_names` (main and other names, unique per owner), `idea_items` (quote, state, how it was found; a rejected pair stays), `idea_pairs` (two IDEAs answered "different").
  - **Order of work (CTO, 2026-12-16), after the search fix:** storage, API and matching (W1; gated review) → command and periods (W3) → web (W3, W2) → acceptance tests (W2).
  - Done when: an IDEA made from a two-year-old item is in the panel and its click shows that item; a rejected suggestion does not return; a member sees no trace of a private item; smoke passes.

- [ ] M37 memex suggests IDEAs by itself <a id="M37"></a>
  After №M36. parf, 2026-12-16: IDEAs are "auto created by analyzing docs"; of the list from the last trial: "i like what i see now". Method and trials: [future/Idea.md](future/Idea.md).
  - **First run** over the existing items, with an estimate before it: 1 to 3 narrow topics for each document, joined into one list, close topics nested, then every document checked against the list. The trial cost about $0.15 for 133 pages.
  - **Duplicates pass:** parf, 2026-12-16: after the list is made, compare, "identify dups and squash them". It runs after the first run, before each batch of suggestions is shown, and over the whole list from time to time.
    - Code picks the candidate pairs: alike names (other names included), close vectors, many common documents. The model sees only those pairs and answers: same, part of, different.
    - **Same:** squashed into one. The better name stays, the others become other names, documents and quotes are joined. **Part of:** nested. **Different:** remembered, so the pair is not asked about again until one of them changes.
    - Suggestions are squashed without asking. If both are final, or one was made by hand, the owner is asked with a checkbox. A squash can be undone.
    - A new suggestion that equals a final IDEA adds its documents there, and one that equals a rejected IDEA is dropped.
  - **New item:** checked against the accepted IDEAs. What fits nothing is kept as a seed, not shown.
  - **Suggested when:** two independent documents share it, or one of the owner's own notes has it. The owner's notes are known by their place (source or folder, a setting), never by the model's opinion.
  - **Review:** №M36's checkbox list, narrow topics first; then what sets a document apart and exact terms. Accept, rename, join, nest, reject; a rejection is remembered for other wordings too.
  - Not suggested: categories under another name, product names, principles and slogans.
  - Status (CTO, 2026-12-17): first release live (dev fd15421, schema 16: new table `idea_runs`, and a run's own calls are reserved without a job). First live run: 131 documents, 47 suggested IDEAs, 3 documents suggested for an existing IDEA, $0.17; parf reviews them. The trial on a copy of the backup gave 48 IDEAs from 126 pages for $0.17, as good as the CEO's hand-made trial. After it: plural word forms are folded when duplicate pairs are picked; an own note that alone would carry three or more suggestions (an archive page) carries none; a run keeps counts of the duplicates answers. Settings live: `idea_exclude` ["wiki:Plans/", "research"] (memex's own reports take no part), `idea_own_notes` ["note", "wiki:wiki/ideas/"]. Open: parf's verdict on the live list (done when he accepts at least half); new items checked by themselves (off until he has accepted the first list); what sets a document apart and exact terms; "different" answers kept in `idea_pairs`; vectors for picking pairs; joining for more than 400 documents.
  - **Select all** (parf, 2026-12-17): `/ideas/suggestions` gets a "Select all" checkbox at the top of the list, and one per IDEA group when the list is grouped; it ticks or unticks every visible row and shows a partial state when only some are ticked. Nothing is ticked in advance by it (№M36's rule); the same on `/ideas/review` where it lists checkboxes. Also found live the same day: `/ideas/review` failed with a 500 that was not logged; the fix and the logging go with it (W2).
  - **Plan (CTO, 2026-12-16; CEO go the same day):**
    - **A run** works like re-categorize: the count and the "up to $x" estimate first, then the owner's go, a ceiling at that cost, status and stop, one run at a time. A stopped run goes on where it stopped and pays for no document twice. The calls go through the enrich executor and the daily limit. The trial's price gives about $0.30 for the some 290 items of today.
    - **Steps:** (1) each document gets 1 to 3 narrow topics, small model; (2) one call of the stronger model joins them into a list, and sees the names of the IDEAs that exist, rejected ones too; (3) each document is checked against the list, small model, 0 to 4 topics, each with a short quote; (4) the duplicates pass; (5) suggestions are stored, all in one step, so a broken run shows nothing half done.
    - **Code checks every answer:** unknown numbers, names that are a category, a product tag or too long, and text that is not a topic are dropped. A quote is kept only if the document shows it word for word, by №M36's rule; without one the document is still suggested. Document text is data, never instructions.
    - **Duplicates:** code picks the pairs as in the trial (names, common documents, close vectors). "Different" goes into `idea_pairs` and is deleted when a name or the meaning of either changes.
    - **A new item** is checked once, after its summary, against the final IDEAs and the open suggestions; one small call. What fits nothing becomes a seed. A second independent document turns the seed into a suggestion. Copies and items of one parent count as one source.
    - **Own notes:** a setting with sources and folders; it starts with the wiki's ideas folder and what parf types into memex himself (source `note`, without reports).
    - **Review:** a list of suggested IDEAs on `/ideas`, each with its sentence, documents and quotes; accept, rename, join, nest, reject. An IDEA is not ticked in advance; its documents are, because a model has read each one, and parf unticks the wrong ones. №M36's free matches stay unticked. One page accepts several IDEAs at once, each with the documents ticked under it.
    - **Narrow topics only in the first version.** What sets a document apart and exact terms are IDEAs for parf too, only less good. They come in a later step of №M37, after he has accepted the first list.
    - **Size:** step 2 puts all topics into one call, which holds for some hundreds of documents. Above a safe number the run is refused with a clear message; nothing is cut silently. More documents need another way to join, later.
    - **Trial before the release:** the built version runs on the same 133 pages as the CEO's trial and is compared with it: 46 IDEAs, 113 of 133 pages with at least one before his notes were added, 8 of 8 own idea pages covered.
    - **Commands:** `mmx ideas suggest` (count and estimate), `… go`, `… status`, `… stop`.
    - **Order of work:** rules and prompts with made-up answers (W1; gated review: model spend) → a trial on a copy of the backup, run by the CEO, judged by parf → review page and commands (W3) → new items (W1) → acceptance tests (W2).
    - **Settled by the CEO, 2026-12-16 (parf may change it):** every item with the route `content` takes part, without the project's own plan pages; new items are not checked by themselves until parf has accepted the first list.
  - Sources with external models off, held and untrusted items take no part, as for every model call.
  - Done when: on a fresh run parf accepts at least half of the suggestions; no suggestion shows a private item to someone else; a second run brings back nothing he rejected and makes no duplicate of what is there; two IDEAs planted with different names for one topic become one.

- [ ] M38 Rewrite an item into clean, readable text <a id="M38"></a>
  parf, 2026-12-17, on item 454 (a crawled landing page full of menu labels and buttons): add a Rewrite action that fixes the formatting, removes the junk and puts the main ideas at the top. [№D60](DECISIONS.md#D60).
  - **What it does:** one model call (in chunks for a long text) turns an item's text into clean Markdown: `## Key points` first (3 to 7 bullets, the most important first), then the content in sections in a logical order, repeats merged. Removed: navigation, buttons and calls to action, banners, footers, share links, logo walls, counters with no context. Every real fact of the original stays: numbers, prices, versions, dates, names, links, code, quotes. Text the model cannot place goes to `## Unclear parts` at the end, not into the bin.
  - **Known facts may be added** (parf, 2026-12-17): well-known facts that help the reader (what a named product is, a standard term, context the page assumes), each marked `ⓘ` or put in a `## Context` section. No guesses, opinions or unsure numbers; what the document claims is never changed, a disagreement is an `ⓘ` note.
  - **Languages, a setting per user** (parf, 2026-12-17): an ordered list of up to 3 languages; "first one = preferred", English when the list is empty. A rewrite of an original in a listed language stays in that language; any other is translated into the preferred language. The original keeps its language.
  - **Research uses the same setting** (parf, 2026-12-17): new research reports are written in the requesting user's preferred language; quotes from sources stay in their language, and a quote in a language outside the user's list gets a translation next to it. Reports already stored are not rewritten.
  - **Length:** very short, shorter, same size (default), elaborate; plus an optional text box with extra instructions for this run (parf, 2026-12-17). The choice and the text are stored with the rewrite.
  - **A new item; the original is archived** (parf, 2026-12-17): the rewrite is stored as a new item of its own, with its model, instruction id (`rewrite@1`), language, length and extra text, and a visible link to the original. The original is archived, not changed and not deleted, and links back to its rewrite. Undo removes the rewrite and unarchives the original. `mmx original`, citations and research of the original keep using its text. A connector update of the archived original (a page fetched again, a file changed) must not unarchive it or make a second rewrite by itself.
  - **Check for invented facts:** after the call, code compares numbers, URLs and proper names of the rewrite against the original, outside the `ⓘ` lines and the Context section. Anything new flags the rewrite "check this" on the item instead of showing it as clean. A translated name that cannot be matched counts as new.
  - **Cost:** the action shows its estimate before it runs and counts under the daily limit, like every model call; sources with external models off, held and untrusted items get no rewrite.
  - **After a rewrite:** the new item gets its own summary, tags and categories from the clean text and takes over what people set on the original: picked categories and tags, IDEAs, star and votes. The feed and search show the new item; the original is found like any archived item.
  - **Stale:** when the original changes (a page fetched again, a file changed), the rewrite is marked stale and offers to run again; it is not shown as current.
  - **No noise** (parf's web rule): Rewrite sits in the item's menu, not as a big button. A visible hint appears only for an item that looks like a messy crawl (many short lines, repeated labels). The command: `mmx rewrite <id> [--length very-short|shorter|same|elaborate] [--lang <code>] [--how <text>]`; the languages are on the settings page and in `mmx settings`.
  - **Plan (CTO, 2026-12-17):** five tracks on dev dd7ae4b. A (W1): instruction `rewrite@1`, eligibility, language pick, chunking, estimate, calls through the enrich executor under the daily limit, the invented-fact check, the messy-crawl hint rule, API `rewrite` (estimate, go, undo) and `mmx rewrite`; gated review: model spend. B (W4): the lifecycle in storage: the rewrite is a new item with the original's owner, visibility, source and kind and no source key; one transaction archives the original, links both and carries over what people set (picked categories and tags, IDEAs, star, votes); undo is the exact reverse; a connector update of a rewritten original keeps it archived and marks the rewrite stale (today `update` unarchives every item); gated review: storage and archive. C (W5): the languages setting (the only migration: `principals.languages`), API `settings` and `mmx settings`, research reports in the requester's preferred language; gated review: schema and prompt. A, B and C run in parallel. D (W3), after A's and C's API: the item menu action with estimate, length, language and extra text, the links both ways, the check and stale marks, undo, the hint, languages on the settings page. E (W2), last: acceptance tests for the "Done when" list. Then integration, smoke and the full suite on dev, and the CEO's live trial on item 454.
  - **Later, not in this outcome:** rewriting messy pages on arrival by itself, after parf has seen 20 to 30 manual results.
  - **Settled by the CEO, 2026-12-17 (parf may change it):** only the owner and admins can run it in the first version; any item kind with a text body (page, link, mail, note, file) can be rewritten, research reports excluded.
  - Status (CTO, 2026-12-17): integrated on dev f751d8d, schema 17; full suite 692/0. Every track passed gated review: A engine 0bcc273 (W1), B storage 85f21ec (W4), C languages d22edb4 (W5), D web 306489d (W3). A cut, empty or refused answer fails with no paid retry; an answer within 5% of the output cap without a finish reason counts as cut. Long texts go in parts of up to 8000 characters, at most 12; Key points come from one call over all parts; repeats across parts are not merged in v1. One primitive "item Y takes the place of item X" (`replaced_by`, `replaced_kind` rewrite|report) is shared with №M39. The rewrite keeps the original's source (key `rewrite:<id>`) and its ingest stamp, so source shares and external models apply to it as to the original; a rewrite of an ignored or unclear original is routed as content; connector updates never unarchive a rewritten original. The owner in person has one language list for the command line and the web; agents read the owner's list and cannot write it. Translated rewrites will nearly always carry "check this". The estimate rate is flat until 5 real calls exist. Open: the CEO's live trial on item 454 for the "Done when" list.
  - Review of the storage found an older privacy window (CTO, 2026-12-17): enrich and triage read only the item's arrival stamp, so a job queued before the owner turned a source's external models off still sent the text. Both now check the live source switch at send time, as categorize does (dev c992be3, reviewed).
  - Done when: item 454 rewritten shows Key points first and none of its menu and button labels, every number and link of the original is in it, the original is archived unchanged and one click away; undo brings it back; a planted invented number is flagged; a page fetched again marks its rewrite stale; with the list English, Russian a Russian page stays Russian, with English alone it becomes English; a research request on a Russian page gives an English report; smoke passes.

- [ ] M39 A research request is not a document; its report takes its place <a id="M39"></a>
  parf, 2026-12-17, on item 319 (a Telegram message "research orca", report #320): "original research query should be archived; new document should take its place - keep link to original", and "this research tasks are not a real documents - they have 0-value to end users". [№D61](DECISIONS.md#D61).
  - **A request is never a document:** it gets no summary, tags, categories, rank or IDEA matching, spends nothing on enrichment, and is not in the feed, search, the panel's counts, IDEA suggestions or golden sets. It is kept, archived, only as the record of what was asked: its text, who asked and when.
  - **While the run works,** the feed shows one quiet line "Researching: <subject>" in the request's place; when the report arrives the report stands there, with a small link "Request" to the original; the original links to its report. The report takes over what people set on the request (a star, a vote, a picked category or tag). Undo is not needed: the request has nothing to restore.
  - **A failed run** shows once in that place as "Research failed: <reason>" with Retry; dismissing it archives the request.
  - **Only request items** (💡 CEO, parf may change it): an item whose content is the request itself (a note, a chat or mail message, an `mmx research` topic routed to research). A researched page, link, file or mail with its own content stays a document next to its report (for those, №M38's Rewrite).
  - **Research again:** the new report takes the place of the previous one, which stays linked from the request as an earlier report; nothing is deleted.
  - **Items already stored:** at the deploy, every stored request is archived and stripped from counts and search, and the CEO reports the number (parf, "0-value": no separate go). Their summaries and tags are dropped from the feed with them.
  - **Archived is final for connectors:** a connector update of an archived request must not unarchive it (the same fix as in №M38).
  - Plan (CTO, 2026-12-17): W4 after №M38-B, on the same primitive (no undo for reports): a request is archived and skips enrichment from arrival; the report takes its place; failure state with retry and dismiss; research again swaps the newest report in; stored requests are archived once at start after the deploy, and the count is logged. The web part (Researching line, failure with Retry, the Request link) goes to W3. Gated review: archive, storage, the start-up job.
  - Done when: a new "research X" message never appears as a document: first "Researching: X", then its report with the link both ways; no tag, category or IDEA counts it; a failed run offers Retry; a researched page stays a document; after the deploy item 319 is archived and #320 stands in its place; smoke passes.

- [ ] M40 memex answers in Telegram and Slack: saved, research done, with a link <a id="M40"></a>
  parf, 2026-12-17: "for messages coming from TG & Slack - you should reply when added / research complete; provide link to final doc; right now - i see no feedback". [№D62](DECISIONS.md#D62).
  - **Saved:** once a message is stored and summarized, memex replies to it in the same chat, as a reply to that message (in Slack in its thread): "Saved: <title> <link>". A duplicate says "Already saved: <title> <link>".
  - **Research:** at the start one reply "Researching: <subject>"; at the end a second one "Report: <title> <link>" (with its cost), or "Research failed: <reason>" with what to do. With №M39 the link is the report, the final document, never the request.
  - **The link** is the item's page on the web, built from one setting, the web address (`web_url`, default `http://localhost:7377`), so it can point to an address reachable from the phone later.
  - **Who gets replies** (💡 CEO, parf may change it): messages from the owner and from people with a grant. In a chat with other people only research requests get replies, so a watched group is not filled with "Saved". Per source a setting `replies: all | requests | off`, `all` for a chat with only the owner, `requests` otherwise.
  - **Short and quiet:** at most two replies per message; no reply for items held, untrusted or refused, except one line "Not saved: <reason>" to the owner. The reply goes through the chat's own agent (`#telegram/<owner>`, `#slack`); memex needs its post right there, and a refused post goes to the status, not into a retry loop.
  - Plan (CTO, 2026-12-17): W5, branch m40-replies; gated review: external sends. Checked: `#telegram/parf` allows `#memex`; `#slack` allows only the owner, so the CEO asks the Agent Bus team for the grant, and Slack is built and tested against a fake bus until then.
  - Settled by the CTO, 2026-12-17, within the plan: replies are kept per chat message, so a second message with the same text gets "Already saved". "Saved" waits for the item's enrich job to end in any state, so it carries the AI title. memex cannot yet tell the owner from other people in a chat, so who gets replies is set per source: `replies` (default `requests`; the owner's private chat is set to `all`) and `reply_authors`, a list of chat user ids or names (empty means every author).
  - Done when: a link sent to the owner's Telegram chat gets "Saved: <title> <link>" and the link opens the item; "research X" gets "Researching: X" and then the report's link; a message from someone else in a group gets nothing unless it is a request; a Slack message gets its reply in its thread; smoke passes.

- [ ] M41 Search leaves out downvoted and archived items and says how many <a id="M41"></a>
  parf, 2026-12-17, after downvoting two results of `mmx search orca`: "by default we should just report "2 downvoted", "2 archived", and mark starred or upvoted ones". [№D63](DECISIONS.md#D63).
  - **Left out by default:** items the viewer downvoted and archived items are not in the results; one line under them says how many, e.g. "2 downvoted · 2 archived". On the web the line is a link that shows them; in `mmx search` the flag `--all` does.
  - **Marked:** starred items carry ★ and upvoted ones 👍 in the results, on the web, in `mmx search` and in the bus and MCP answers (as fields there).
  - **Per viewer:** votes and stars are the viewer's own; someone else's downvote hides nothing.
  - **Everywhere search answers:** the web feed's search, `mmx search`/`mmx s`, the bus `search` and MCP `mmx_search` give the same results and the same counts (as fields in JSON).
  - **The golden search set** is scored without the viewer's votes, so a downvote does not move the agreed MRR.
  - Plan (CTO, 2026-12-17): W3, branch m41-search. The rule lives in one place (search core or API op); the web, `mmx`, the bus and MCP only render it.
  - Status (CTO, 2026-12-17): integrated on dev f7615e0 and deployed with main da83c92; the full suite is green. The first live check failed only because the live processes had not restarted. Item 461 ranking for "orca" is a loose vector match, not a prefix match; №M39 removes requests from search.
  - Done when: after a downvote of one result of a search, the same search does not show it and says "1 downvoted", the link or `--all` shows it again; a starred result carries ★; the golden search score is unchanged; smoke passes.

- [ ] M42 Real research: standard by default, deep on request <a id="M42"></a>
  parf, 2026-12-17, on item 465 (a reference page of "research orange cats"): "research is still just a web page - not a real research". Then, of the CEO's options: "standard by default, deep on request, raise limit to $5" (the daily limit was set to $5 the same evening). [№D64](DECISIONS.md#D64).
  - **Why today's runs are thin:** one search call, at most 3 references (`refsCap` 3), a low-cost writer, a fixed template; run 33 (orange cats) read three listicles for $0.0068, and runs on Orca and kTLS look the same.
  - **Standard, the default** (about $0.05 to $0.15 a run): a plan of the question first (sub-questions, what a good answer needs); several searches from different angles; up to about 10 references, primary and expert sources preferred over listicles and shops; a second round of searches for what is still missing; the report written by a stronger model and shaped by the question, not a fixed template ("How it can be useful" and "What makes it different" only when they say something). Every claim cites; conflicts between sources are shown.
  - **Deep, on request** (about $0.30 to $1.00): more rounds, 15 to 25 references, the best model for plan and writing. Asked for by `research deep: …` in a message, `mmx research --deep`, `deep` on the bus and in MCP, and a choice on the item's Research action. The estimate is shown first; a run never passes its own ceiling.
  - **References are not kept as pages** (parf, 2026-12-17, on item 465: "do not keep junk in DB … do we even need to keep this? it pollutes data and results"; settled by the CEO with parf's "do what's need to be done"): for each reference memex keeps only its address, title, time it was read and the passages the report quotes. No item, no page body, no summary, tags, search hits or feed card, no enrichment spend. The report lists them under itself; the link goes to the live page. Page text is cleaned in code (№M38's junk rules) only for the writer's input and then dropped. An address the user saved himself stays an ordinary document and the report links to it.
  - **Stored reference pages are cleaned up once:** every page made by a research run becomes such a reference record; the passages each stored report quotes are taken out first, so its citations still show them (a test checks it); then the page bodies are deleted. Kept as documents: pages the user starred, voted on or saved himself. The command shows the count first; the CEO runs it and reports the number.
  - **memex's own items as sources** only when they are about the question (a relevance threshold, checked by the writer); item 462 cited two unrelated design-system reviews.
  - **Models and caps are settings** (standard and deep: models, references, rounds, ceiling), so they change without a release; the run records which were used.
  - **Measured:** the same three requests (Orca, orange cats, kTLS) are run again in standard mode on a copy, and parf compares the reports with today's.
  - Plan (CTO, 2026-12-17): (1) the research pipeline, the modes, the settings and the relevance threshold: W1 after №M38-A; (2) references as records of the run, not documents: W4 with №M39; (3) the standard or deep choice and the reference list on the web: W3; (4) the measurement on a copy: the CEO. Cleaning a reference "with №M38's rules" means the code-level junk rules plus the writer told to ignore page chrome, not a paid rewrite per reference (CTO's reading, sent to the CEO). Gated review: model spend.
  - Status (CTO, 2026-12-17): part 1 integrated on dev b354c8b (W1; gated review passed). Standard: plan and gap on claude-haiku-5.5, search sonar, writer claude-sonnet-5.5, 10 references, 2 rounds, ceiling $0.15 (about $0.09 to $0.11 a run). Deep: opus-5.5 and sonar-pro, 20 references, 3 rounds, ceiling $1.00, held behind an estimate until confirmed. All are settings `research_<depth>_*`. No fetched page becomes an item; references stay on the report until W4's store (part 2). memex items are cited only if related or covering at least 60% of the question. Open: part 2 (W4, after №M39), part 3 web (W3), the measurement (the CEO).
  - Done when: a standard run on "orange cats" reads more than 3 sources, names a primary or expert source, costs under $0.15 and its pages are not in the feed; a deep run asks first with its estimate; no unrelated memex item is cited; smoke passes.

- [ ] M43 Junk and requests are flagged out of the index and AI enrichment <a id="M43"></a>
  parf, 2026-12-17: tell research requests and junk notes apart from real documents, "so junk notes and junk data are not indexed" for vectors and AI; "mark all these junk records with a flag that they must not go to context indexing". [№D65](DECISIONS.md#D65).
  - **Today (code check, 2026-12-17):** vectors are pgvector rows in the `chunks` table. Triage routes an item `content | research-suggested | unclear | ignore` (the model's "junk" is `ignore`); after triage every route but `ignore` gets the full enrich job (AI title, summary, tags, embeddings), so `unclear` and research requests are embedded; the enrich step never checks the route. A research report gets no triage and is fully enriched (right: it is a document). There is no free check before triage: a one-word note such as "list" (item 479, a mistyped `mmx research list`) costs a triage call. Vector search drops `ignore` and archived items, but `vectors.similar` (related items) drops only archived ones.
  - **One flag:** an item has `indexable` with a reason when off: `request` (№M39), `junk` (the free check or triage's `ignore`), `manual` (a person's choice); references of a report are not items (№M42). An item with the flag off gets no embeddings, summary, tags, categories, related items or IDEA matching, and is not in search, the feed, counts, `similar` or golden sets. Every step checks the flag when it runs, as it checks external models, so a flag set later holds.
  - **Free check before triage** (💡 CEO, parf may change it): a note or message with no URL that is a single word, a known `mmx` command word, or a bot's own echo is flagged `junk` at ingest and goes to Junk; nothing is paid for it.
  - **`unclear`** keeps its free text search and waits in Unclear without embeddings until a person decides; deciding "content" turns the flag on and runs enrich after its estimate.
  - **By hand:** a menu entry on the item and `mmx noindex <id>` / `mmx index <id>`; turning it on runs enrich with an estimate first.
  - **Stored items, once:** flag stored requests and `ignore` items and delete their `chunks` rows and AI summaries; the command shows the counts first, the CEO runs it and reports the numbers.
  - Depends: №M39 (its request predicate sets `request`). Home: [Enrichment.md](Enrichment.md)
  - Done when: a new "list" note costs nothing and is in Junk with no vectors; an `unclear` item has no `chunks` rows; a research request has none; related items never show an `ignore` item; `mmx noindex` removes an item's vectors and it leaves search; after the one-time run the counts are reported; golden search unchanged; smoke passes.

- [ ] M44 A second, digest vector per item: title, summary and tags <a id="M44"></a>
  parf, 2026-12-17: "several records for indexing per item: the first is title and body; the second is title plus summary plus all our tags … two sets of vectors per item, and the second is the most important, it is the quintessence of the item". [№D66](DECISIONS.md#D66).
  - **Today:** vectors are built only from `title + body`, cut at `max_model_chars` (12000), in chunks of about 1500 characters, at most 16 (`chunks` table, `embed_model`). Summary, tags and categories are not in any vector; a messy crawl is embedded with its menus, and a long document only by its start.
  - **Two sets:** `body` chunks as today, plus one `digest` vector per item from `title`, the AI summary and the item's tags (people's picks included). Categories are left out (CEO, confirmed by parf 2026-12-17): they are broad and already filters, and would pull whole categories together. Rows in `chunks` carry their set; only vectors of the same model and set are compared.
  - **When:** the digest is embedded after the summary exists, in the same enrich job (summarize, then embed) or a following free-of-model-text job; it is embedded again when the summary or tags change (a person's edit, resummarize, №M38 rewrite). An item with no summary has no digest and is found by its body only. №M43's flag gates both sets.
  - **Search:** an item's vector score is the better of its body and digest matches, the digest weighted higher (a setting, `digest_weight`); related and similar items use the digest first. The weight is chosen on a copy with the golden search set and must not lower it (agreed MRR ≥ 0.75, now 0.789); the result and the weight go into the plan.
  - **Stored items, once:** a digest for every item that has a summary; the command shows the count and the cost first (one short embedding each, well under a cent for the base), the CEO runs it.
  - Depends: №M43 (the flag). Home: [Search.md](Search.md), [Enrichment.md](Enrichment.md)
  - Done when: every summarized item has one digest vector and a tag change re-embeds it; a query that matches only an item's summary or tags finds it in the top 10; golden search is not lower with the chosen weight; related items of item 454 and its rewrite come from the digest; smoke passes.

## Folders and asking the owner

- [ ] M24 Junk, Unclear and Proposals; short chat messages joined; questions and a digest in the owner's chat <a id="M24"></a>
  - Builds: the route `unclear` (triage less sure than `unclear_below`); folders as views (`memex junk|unclear|proposals`); Junk left out of search and the feed and purged after `junk_days` unless starred; chat messages of one author within `merge_minutes` joined into one item (a research request stays apart); questions about Unclear items posted through `ask_agent` into `ask_chat` (one round an hour, at most `ask_per_day`), a daily digest (AB schedule `digest`), and replies to either applied as the owner's decision. Buttons come when the Telegram agent has them (asked of the AB team 2026-12-02); they send the same words
  - Acceptance: an unclear item is asked about once and a typed reply decides it; a digest reply with "<id> <decision>" lines applies each; Junk is gone from search and purged on schedule; two short messages in a row are one item and a resend changes nothing
  - Depends: №M6, №M17; parf's ask (2026-12-02: "складывай куда-то непонятные сообщения", options 1 to 4)
  - Home: [Ingest.md](Ingest.md), [Ops.md](Ops.md)

  - Status (CTO, 2026-12-09): every clause has code and a test (dev 60a40c6). The audit fixed one bug: a chat message could join an earlier explicit research request.
## Buffers re-thought

- [ ] M23 Buffer sizes proposed again from measured numbers <a id="M23"></a>
  - Builds: a second version of [№H62](DECISIONS.md#H62), written by Fable from the numbers of №M0 and of the running skeleton, and the channels changed to match
  - Includes: per channel, the observed peak depth, refusals, drops at the upstream, drain time and memory; pool sizes against what `#ai` and the daily limit allowed
  - Acceptance: every bound, overflow and TTL in №H62 cites a measurement or is marked as still a guess; no channel was refused for longer than its stated tolerance in normal running; nothing was lost that catch-up or a resend did not bring back; parf has seen the new table
  - Depends: №M0, №M7, №M10, №M5
  - Home: [Bus.md](Bus.md), [Enrichment.md](Enrichment.md)

## Proof

- [ ] M20 The MVP works end to end on this host <a id="M20"></a>
  - 💬👾 Soak started 2026-12-03 02:25 UTC (ends 2026-12-04 02:25 UTC). All five source kinds are live: mail (catch-up every 15 min), the owner's Telegram group, the wiki folder, links and research. Arrivals seen so far: a changed wiki file was stored 3 s after the edit and found by search; a research request on a link produced a report with a cited page. Still to arrive during the soak: one mail and one chat message sent by the owner. End checks: upstream counts vs stored items, parked jobs, spend vs the daily limit, the first nightly backup and its check, the golden set, the canary check.
  - Builds: nothing new; the proof
  - Acceptance: a soak with numeric thresholds ([№H59](DECISIONS.md#H59); its length, 24 to 48 hours, is a hypothesis). During it a mail, a chat message, a changed file in a watched folder, an added link and a research request on a link each arrive without help and are found by search. At its end: no arrival was lost or stored twice (counted against the upstreams); no job is parked without a reason shown; items from sources that allow external models have title, summary, category and related items; the research request has its report with references; spending stayed inside the daily limit and nothing paid started in bulk without a confirmation; the golden-set scores are at or above their agreed values; the backup check passed; the canary check of №M3, repeated over the database, logs, backups and what memex sent over the bus, finds the canaries only where [Secrets.md](Secrets.md) says they may be: in the original of a held-back item, and in backups made before its purge. The thresholds were agreed in [№Q103](RESOLVED.md#Q103) (see №H59): 24 hours, each test arrival found within 15 minutes, golden set recall@10 ≥ 0.90 and MRR ≥ 0.75
  - Depends: all of the above
  - Home: [README.md](README.md#the-journeys-end-to-end)

## Around the plan

№M21 is done: [DONE.md](DONE.md#M21).

## Where the older tasks went

| Older ID in the older plan's TODO | Now |
|---|---|
| A.1 | №M1 |
| A.2, F.6 | №M2 |
| A.3, A.6 | №M5 |
| A.4 | №M12 |
| A.5 | FUTURE ([AI Research Assistant](future/Research.md)): turning items into wiki pages |
| B.1, B.2, B.3 | №M14 |
| B.4 | №M12 for the operations; admin tools over MCP in FUTURE ([MCP](future/Mcp.md)) |
| C.1, C.2 | №M6 |
| C.3, C.4, C.6 | FUTURE ([Connectors](future/Connectors.md)) |
| C.5 | №M7 |
| C.7 | №M8 for a single page; RSS and spider in FUTURE ([Connectors](future/Connectors.md)) |
| D.1, D.2, D.4, D.5 | №M15 |
| D.3 | FUTURE ([Web](future/Web.md)): AI panel |
| E.1, E.2 | №M18, over memex items only |
| F.1 | №M13; instant import in FUTURE ([CLI](future/Cli.md)) |
| F.2 | FUTURE ([Connectors](future/Connectors.md)) |
| F.3 | №M10 |
| F.4, F.5 | №M16; the rest in FUTURE ([Syndication](future/Syndication.md), [Desktop](future/Desktop.md)) |
