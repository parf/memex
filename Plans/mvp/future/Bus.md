# memex FUTURE: Bus

MVP page: [../Bus.md](../Bus.md). What FUTURE is and the rule it follows: [../FUTURE.md](../FUTURE.md). Item IDs (**bus-N**) are anchors used by the coverage map ([COVERAGE.md.dist](COVERAGE.md.dist)).

Post-MVP scope for the Agent Bus face and transport. parf's rules stay: "Agent Bus для нас это tool (like mysql)" ([№D14](../DECISIONS.md#D14)) and "we are AB agent (and AB should have its own ingest ~= our usual API)" ([№D23](../DECISIONS.md#D23)).

## Without Agent Bus

> 💬👾 (2026-12-01) Superseded by parf's decision [№D37](../DECISIONS.md#D37): Agent Bus is a required component of memex, and reusable components are built as Agent Bus agents. The item on running without Agent Bus below is no longer a goal. Kept as history, not as planned work.

- <a id="bus-1"></a>**bus-1** Running without Agent Bus. Older spec: "Memex still works **without** Agent Bus: the bus subsystem is optional at install time"; the older README: the CLI and direct import are part of the core, "so memex must work without Agent Bus". The MVP needs Agent Bus on the host ([№H1](../DECISIONS.md#H1)). Direct connectors: [Connectors.md#conn-1](Connectors.md#conn-1); direct model access: [Models.md#models-1](Models.md#models-1). Source: the older plan's Subsystems.md agent bus interface, the older plan's README.md functionality, [../Bus.md](../Bus.md#not-in-mvp).

## More agents, other hosts, names

- <a id="bus-2"></a>**bus-2** More than one memex agent on a host, and talking to a memex on another host. parf on №Q3: "one agent with adapters inside and one database (recommended). - need another - clone again"; the older reading: "A second inbox = a second clone of the repo, which becomes its own agent with its own database". The name is `#memex@<host>` ([№D10](../DECISIONS.md#D10)). The withdrawn №Q1 option `#inbox/wiki@<host>` was meant to leave "room for `#inbox/<other>` instances later". The №Q3 option not taken, as written: "one package, an instance per source (`wiki-inbox/email`, `wiki-inbox/slack`), one shared database" (in today's names: one memex package run as one agent per source, such as `#memex/email` and `#memex/slack`, over one shared database). The agent's note: the MVP's connector agents `#memex/<connector>.in` ([№D45](../DECISIONS.md#D45)) are close to that shape for intake, but behind one core agent that alone owns the database. Source: agent-setup.md №Q3, agent-setup.md №Q1, [../Bus.md](../Bus.md#not-in-mvp).
- <a id="bus-3"></a>**bus-3** №Q41 residue: a bus name for the collector if it runs as its own process. Suggestion: "`#memex@<host>` for the service (queries, admin, MCP) and `#memex/ingest@<host>` for the collector if it runs as its own process"; "A separate name for the collector is decided when the process layout is" (№Q27 / №Q84). Source: components.md №Q41.
- <a id="bus-4"></a>**bus-4** №Q2 residue and the checkout reading. Options not taken: a bundled agent inside `src/agents/` in the Agent Bus repository ("reusable by others") ⭐; a package next to the wiki. parf's words "separate agent; based on checkout location" were read by the agent as "the agent runs from its checkout and takes its identity from where it is checked out, so one checkout = one agent"; that reading is not parf's words and is not followed by the MVP ([../DECISIONS.md](../DECISIONS.md#not-carried-over)). Source: agent-setup.md №Q2, the older plan's README.md decided.

## Bus storage

- <a id="bus-5"></a>**bus-5** Using the bus's key-value store or locks for memex's own state (schedules are used in the MVP). Source: [../Bus.md](../Bus.md#not-in-mvp) (no older source; an MVP-page item).

## Bus ingest and methods

- <a id="bus-6"></a>**bus-6** Bus ingest of every item shape the older spec named: "an agent sends an item (a note, a link, a file reference, or a full item) to `#memex@<host>` and gets the same result the HTTP API would give. Forwards from other bus agents (mail, Slack, Telegram subscriptions) arrive the same way." The MVP's add takes a note or a link ([../Api.md](../Api.md)); a file reference and a full item handed in by an agent are post-MVP. Source: the older plan's Subsystems.md agent bus interface.
- <a id="bus-7"></a>**bus-7** An `attachment` method. The older task A.4 listed the bus methods "`list`, `get`, `attachment`, `done`, `skip`, `poll`, `status`, with read / write roles". In the MVP an attachment is recorded (name, type, size, hash) inside the kept original and is not extracted or searched; a method that hands out one attachment comes with extracted attachments ([Storage.md#storage-8](Storage.md#storage-8)). `done` and `skip` belong to the wiki hand-off ([Research.md#research-1](Research.md#research-1)). Source: the older plan's TODO.md A.4.

## What the host offers

- <a id="bus-8"></a>**bus-8** Host facts from the hand-over notes of 2026-12-01 not named on the MVP subsystem pages, kept as a record: agents also live on the host for `#qdrant`, `#smtp/<account>`, `#rag/mdhouse`, `#webhook` and `#eventlog`; Agent Bus client libraries exist for go, java, php, python and rust besides the TypeScript one the MVP uses (`src/clients/` in the Agent Bus repository). (`#smtp/<account>` was used to send the test mails of the spike, [../reports/m0-evidence-20261202.md.dist](../reports/m0-evidence-20261202.md.dist).) Source: the older plan's HANDOFF.md §1.
