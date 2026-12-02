# memex FUTURE: Ops

MVP page: [../Ops.md](../Ops.md). What FUTURE is and the rule it follows: [../FUTURE.md](../FUTURE.md). Item IDs (**ops-N**) are anchors used by the coverage map ([COVERAGE.md.dist](COVERAGE.md.dist)).

Post-MVP scope for installing, packaging, running and publishing memex. Decided by parf and kept: "install with npm (typescript)" ([№D15](../DECISIONS.md#D15)); "taget - linux/mac" ([№D18](../DECISIONS.md#D18)); PolyForm Noncommercial 1.0.0 ([№D19](../DECISIONS.md#D19)).

## Packaging and platforms

- <a id="ops-1"></a>**ops-1** Packaging and installation from npm. ❓ №Q58 What is the package called on npm? "`memex-kb` is taken on PyPI by another project (`memex-kb`). npm registry on 2026-12-01: `memex` and `memex-cli` are taken; `memex-kb` and `memexkb` return 404 (free); the `@memex` scope was not checked." Options: `memex-kb` ⭐; a scope `@memex-kb/cli`, `@memex-kb/server`, … 🌟; `memexkb`. Source: functionality.md №Q58, [../Ops.md](../Ops.md#not-in-mvp).
- <a id="ops-2"></a>**ops-2** macOS: decided as a target platform ([№D18](../DECISIONS.md#D18)); the MVP installs on parf's Linux host only. Source: functionality.md platforms and license, [../Ops.md](../Ops.md#not-in-mvp).
- <a id="ops-3"></a>**ops-3** ❓ №Q61 Windows? Suggestion: "Not a target. Linux and macOS only, as parf said; nothing is done to block WSL, and nothing is tested there." Source: functionality.md №Q61.
- <a id="ops-4"></a>**ops-4** №Q81 residue (MVP assumption: one repository, one directory per subsystem): "one repository, one package per subsystem (npm workspaces: `packages/core`, `packages/storage`, …), published as one `memex` install" 🌟; "several repositories". Source: subsystems.md №Q81.
- <a id="ops-5"></a>**ops-5** Process layout for a team server. №Q84 suggestion: "One `memex serve` process hosting api, web, mcp, the ingest schedulers and the pipeline workers, with a flag to run workers separately on a team server" (the MVP has one process; the separate-workers flag is here). №Q27 options not taken: "one program: collector + bus methods + MCP, and the web server as a second process on the same database" 🌟; "three separate services". Source: subsystems.md №Q84, components.md №Q27.
- <a id="ops-6"></a>**ops-6** №Q19 residue (MVP assumption: the package directory is a link to the checkout): "the runner's `install wiki-inbox git <url> <full-commit>` (pinned copy; every change needs a commit and `install --replace`)" ⭐; "a copy step (`make install`) from the checkout into `agent.d`". Source: agent-setup.md №Q19.
- <a id="ops-7"></a>**ops-7** №Q4 residue. The MVP runs with the runner sandbox **on** ([../QUESTIONS.md №Q4](../QUESTIONS.md#older-questions-needed-for-the-mvp)), where "the agent can write only its own work folder and reach only the bus"; where the data then lives is settled by [№Q102](../RESOLVED.md#Q102) (the database in the runner work directory of `memex/core`, `~/var/memex` a symlink to it). Kept as a record of what was not taken: the first suggestion "On. Standard-library Python only (`sqlite3`, `email`, `json`), no outside network" (its Python part is obsolete); the choice "sandbox off for this agent, or the work folder to be a place we accept as the data home"; and the later suggestion "sandbox **off** for this agent, because its data lives in `~/var/ab-wiki`", withdrawn with that path. Source: agent-setup.md №Q4.

## Data safety and audit

- <a id="ops-8"></a>**ops-8** ❓ №Q8 Retention and backup. Suggestion: "Keep everything; a nightly `sqlite3 .backup` copy into the work folder, 7 kept. Revisit when the file passes 1 GB." The MVP has a backup with a tried restore; retention rules are here. Source: agent-setup.md №Q8, [../Ops.md](../Ops.md#not-in-mvp).
- <a id="ops-9"></a>**ops-9** Export of everything in open formats ("Backup and export of everything in open formats", web idea). Source: web.md admin and health, [../Ops.md](../Ops.md#not-in-mvp).
- <a id="ops-10"></a>**ops-10** The full audit log. Original design: "audit - who changed and when and from what IP"; "configurable history per channel". Web idea: "Audit log: who viewed, shared, changed or deleted". The agent's gap note: "Per-channel audit with IP". The MVP logs owner actions only. Source: ai-k-db.md task notes, web.md admin and health, wiki idea page ai-k-db coverage table.

## Health

- <a id="ops-11"></a>**ops-11** Metrics over time and alerts. Web idea: "Dashboard: arrivals per day and per source, queue lengths, failures, storage size"; older task D.4 acceptance: "pausing a source in the browser stops its intake; the dashboard counts match the database". Source: [../Ops.md](../Ops.md#not-in-mvp), web.md admin and health, the older plan's TODO.md D.4.

## Project site and documentation

- <a id="ops-12"></a>**ops-12** The public site `memex.work` beyond the one-page sample (web ideas, agent's): "What Memex is, install instructions, documentation, changelog"; "A live public demo knowledge base, read-only"; "License and commercial licensing contact". Documentation on the site beyond the README. Source: web.md public site, [../Ops.md](../Ops.md#not-in-mvp).
- <a id="ops-13"></a>**ops-13** Site recheck: "`http://memex.work/` did not redirect to HTTPS when last checked, and `https://www.memex.work/` failed certificate validation. A recheck, not MVP work." Source: [../Ops.md](../Ops.md#already-have) (no older source in the harvested set; an MVP-page item).
- <a id="ops-14"></a>**ops-14** Project facts recorded under "Decided" in the older plan and not restated in the MVP plan (only the repository description, in parf's wording, and the `memex.work` line, confirmed by parf, carry his words or confirmation): "Copyright: © the author. Author homepage <https://parf.dev>, contact address in the repository README (for the license notice and package metadata)"; the repository description in parf's wording: "Memex Knowledge Base: a live, semantic, AI-backed knowledge base for teams or localhost. Ingests mail, chat, trackers and files; search and curation via Web, CLI, MCP and apps."; "Project home is `memex.work`; `parf.dev` is the author's site, not the project's (confirmed by parf)"; the site in the same repository (`site/`), deployed by GitHub Pages through `.github/workflows/site.yml` on every push that changes `site/`, with DNS in Cloudflare (four A and four AAAA records to GitHub Pages, `www` CNAME to `parf.github.io`, all DNS-only); first commit 2026-12-01 with `README.md`, `LICENSE.md`, `NOTICE`, `.gitignore`. Source: the older plan's README.md decided.
- <a id="ops-15"></a>**ops-15** Commercial licensing. From №Q60: "A team using memex inside a company is commercial use and needs a separate license from the author"; "Describe it as source-available, not open source". The thread's framing: "All PolyForm licenses publish the source, but none is "open source" in the OSI sense, because they restrict commercial use; the accurate label is **source-available**." The other licenses weighed, as written: "PolyForm Strict 1.0.0: non-commercial use only, no modification or redistribution (as Agent Bus)" ⭐; "PolyForm Small Business 1.0.0: free also for companies under 100 people and under $1M revenue"; "PolyForm Shield 1.0.0: free for any use except building a competing product". The comparison the agent put to parf: "is a team using memex internally at a company "commercial use"? Under Noncommercial and Strict it is, so such a team needs a paid license; under Small Business or Shield it would be free." parf: "Noncommercial". A commercial-license path is post-MVP. Source: functionality.md №Q60, the older plan's README.md decided.
- <a id="ops-18"></a>**ops-18** Offers to parf left unanswered at the hand-over of 2026-12-01 (the agent's offers, not decisions): "update the public repo README and the site to the four sharing levels" ([№D20](../DECISIONS.md#D20)); "put the long "What Memex is" text on the site" (the product definition, [FUTURE.md#gen-12](../FUTURE.md#gen-12)). The third offer, whether the plans move into the public repository, is №Q94, now a note on [№M21](../DONE.md#M21). Source: the older plan's HANDOFF.md §2.

## Public name and domains

- <a id="ops-16"></a>**ops-16** Public name risk, from the name check (a fact sheet, "not legal advice"): "Fine as an internal project name. Risky as a public product or company name in the US without a lawyer's check; a distinctive compound (for example a prefix or suffix on memex) would be safer"; one live US registration for MEMEX covers AI software (class 9, Atlas Futures, Inc., 2025-08-19), "overlap is arguable"; "US trademarks only: EUIPO, UK and WIPO were not checked"; `memex-kb` "is already a product name in the same niche" (chriskd's tool, PyPI `memex-kb`), and parf had said "https://memex-kb.dev/ << name so far"; compounds with no product found: `memexdb`, `teammemex`, `memexbase`. Names considered for №Q18: kbus, aikdb, memex, intake, ab-wiki. The trademark records and the other products are copied below ([ops-21](#ops-21), [ops-22](#ops-22)). Source: name-memex.md summary, name-memex.md trademarks, name-memex.md memex-kb, name-memex.md options, agent-setup.md №Q18.
- <a id="ops-17"></a>**ops-17** Domains: `memex.work` registered by parf; the alternative named then, `memex.software` ("most descriptive"); the caution "cheap TLDs are sometimes scored down by mail filters, which matters only if mail is sent **from** the domain"; the full domain and registrar tables are copied below ([ops-19](#ops-19), [ops-20](#ops-20)). Source: name-memex.md domains, name-memex.md registrar availability.

## Appendix: the name check, copied

Copied on 2026-12-02 from name-memex.md, unchanged, so the tables do not depend on the older file. The check was the agent's, made on 2026-12-01 for №Q18 and №Q44: "DNS and whois lookups from this host; the USPTO trademark search index (`tmsearch.uspto.gov`) and the USPTO status page for serial 74114835; web search. **US trademarks only**: EUIPO, UK and WIPO were not checked. This is a fact sheet, not legal advice."

<a id="ops-19"></a>**ops-19** Domain availability (DNS and whois, 2026-12-01). Source: name-memex.md domains, name-memex.md memex-kb.

| Domain | State | Holder / note |
|---|---|---|
| memex.com | taken | SAS Institute Inc. (registered 1997; from its Memex Technology acquisition) |
| memex.io | taken | privacy proxy; nameservers at dan.com (a domain marketplace) |
| memex.ai | taken | privacy proxy, registered 2019, expires 2028 |
| memex.dev, memex.cloud, memex.us | taken | nameservers at Afternic (a domain marketplace) |
| memex.net | taken | nameservers at Squadhelp (a name marketplace) |
| memex.tech | taken | redirects to workshop.ai (Atlas Futures, Inc.) |
| memex.garden | taken | the WorldBrain Memex product |
| memex.sh | taken | registered 2025-03 |
| memex.app, .so, .co, .org, .xyz, .wiki, .team, .tools, .run | taken | various |
| memexdb.com, memexhq.com, usememex.com, openmemex.com, getmemex.com | taken | |
| memex.work | **no registration found** | whois: "No Data Found" |
| memexkb.com, teammemex.com, memexbase.com, memex-db.com | **no registration found** | whois: "No match" |
| memexdb.io, memexdb.ai | **no registration found** | whois: "Domain not found" |
| memexdb.dev, memexkb.dev | no DNS; whois gave no answer | probably free, not confirmed |

A domain with marketplace nameservers is usually for sale; prices were not checked.

The `memex-kb` update, same day:

- parf: "https://memex-kb.dev/ << name so far". The domain **memex-kb.dev** had no DNS record and no whois
  answer when checked, so it looks unregistered; `memex-kb.com`, `.io`, `.ai` and `.org` returned
  "no match / not found".
- **`memex-kb` is already a product name in the same niche**: chriskd's CLI-first knowledge base at
  memex-kb.sh, PyPI package `memex-kb`, GitHub `chriskd/memex-kb` (MIT, v0.3.2, quiet since May 2026).
  Researched in `memex-kb`. No trademark for it was found in the USPTO index, but two knowledge-base
  tools called memex-kb would be confused, and the PyPI name is taken.

<a id="ops-20"></a>**ops-20** Registrar prices, from parf's screenshot (2026-12-01): available `memex.<tld>` with first-year / renewal price. Source: name-memex.md registrar availability.

| Domain | Price / year | Note |
|---|---|---|
| memex.work | $10.20 | cheapest sensible one; reads as "team memory at work" |
| memex.nexus, memex.foo, memex.boo, memex.mov | $10.20 | `.foo` / `.boo` / `.mov` are HTTPS-only Google TLDs |
| memex.contact | $12.20 | |
| memex.company, memex.business | $18.20 | |
| memex.how, memex.report, memex.esq | $20.20 | |
| memex.help, memex.supply, memex.management | $22.20 | |
| memex.works | $33.20 | |
| memex.software | $35.20 | most descriptive |
| memex.vision, memex.industries | $39.20 | |
| memex.center | $28.20 | second screenshot |
| memex.enterprises | $30.20 | second screenshot; fits a team product |
| memex.direct, memex.express | $33.20 | second screenshot |
| memex.expert | $54.20 | second screenshot |
| memex.storage | $500.20 | second screenshot; descriptive but priced out |
| memex.inc, memex.security, memex.protection | $2,000.20 | second screenshot |
| memex.link (premium) | $135.20 | |
| memex.new | $400.20 | |

Unavailable there: `.xyz`, `.co`, `.cloud`, `.tech`, `.biz`, `.pro`, `.online`, `.site`, `.page`, `.group`,
`.build`, `.space`, `.chat`, `.systems`, `.tools`, `.email`, `.network`, `.digital`, `.wiki`, `.team`,
`.consulting`, `.website`, `.cam`, `.technology`, `.directory`, `.codes`, `.exchange`, `.host`.

> 💡👾 `memex.work` (short, cheap, fits a team product), with `memex.software` as the descriptive alternative. One caution for `.work`: cheap TLDs are sometimes scored down by mail filters, which matters only if mail is sent **from** the domain.

<a id="ops-21"></a>**ops-21** US trademarks containing MEMEX (USPTO index, 12 records). Source: name-memex.md trademarks.

| Mark | Status | Serial / Reg. | Class | Owner | Goods / services (short) |
|---|---|---|---|---|---|
| MEMEX | **LIVE**, registered 2025-08-19 | 98889394 / 7904308 | 9 | Atlas Futures, Inc. (Delaware) | downloadable AI software for software research, engineering and development, code generation, LLM integration for data processing, search and analysis, collaboration |
| MEMEX | **LIVE** | 98651178 / 7760481 | 9 | Dongguan Zhanhong Weaving String Co., Ltd. | eyeglass lanyards, magnetic tape (unrelated goods) |
| MEMEX | dead, abandoned 2024-12-10 | 98399092 | 42 | Atlas Futures, Inc. | cloud software for data curation, exploration, analysis, enrichment, deduplication, collaboration |
| MEMEX | dead, cancelled 2023-02-24 | 74114835 / 1706334 | 9 | SAS Institute Inc. (originally MEMEX Information Systems Ltd) | software for information retrieval |
| MEMEX | dead, cancelled | 76625339 / 3147224 | 35, 42 | Memex Technology Limited (UK) | database management, programming for intelligence data |
| MEMEX THE ANSWER TO YOUR SEARCH | dead, cancelled | 76487793 / 3022392 | 9, 35, 42 | Memex Technology Limited (UK) | same line |
| MEMEX | dead, cancelled | 87100500 / 5551340 | 37, 42 | Memex Inc. (Canada) | software and hardware for CNC machine monitoring |
| MEMEX | dead, abandoned | 73651300 | 35, 42 | Memex Information Corporation | information storage and retrieval services (1987) |
| MEMEX | dead, cancelled | 86155718, 77745321 | 5 / 35, 10 | Life Code LLC; Chase Medical LP | supplements; radiology apparatus |
| MEMEX RICH, MEMEX PLUS | dead | 87353610, 86584849 | 25 | individuals / small firms | shoes, insoles |

What it means for this project:
- The live class 9 registration is the one that matters. A knowledge database with AI search is not the
  same product as an AI coding tool, but the listed goods include "integrating large language models
  for data processing, search, and analysis" and "collaboration", so overlap is arguable.
- The earlier class 42 filing by the same owner (data curation, deduplication, collaboration) was
  abandoned, and there is no live class 42 MEMEX registration in the US index.
- The older information-retrieval registrations (SAS / Memex Technology) are all cancelled.

<a id="ops-22"></a>**ops-22** Other products using the name. Source: name-memex.md other products.

| Product | What | Relation to this project |
|---|---|---|
| Memex (WorldBrain, memex.garden) | personal knowledge base / web annotation, active (v2 releases in 2026) | **closest in meaning**; personal, not team |
| Memex → Workshop (Atlas Futures, memex.tech → workshop.ai) | AI app-building tool; holds the live US mark | name owner |
| SAS Memex (Memex Technology Ltd, Scotland; bought by SAS in 2010) | intelligence analysis for law enforcement | legacy, marks cancelled |
| Memex Inc. (Canada) | industrial IoT, machine monitoring | different field |
| Memex AI (PeerPush listing) | "decision layer for AI-native software teams" | adjacent |
| `chriskd/memex-kb`, `iamtouchskyer/memex` | open-source agent memory / Markdown knowledge bases | same niche, small |
| DARPA Memex (2014–2017) | deep-web search research program | historical |
