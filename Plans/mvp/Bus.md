# Bus

Subsystem 9 of [the MVP plan](README.md). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

memex is an Agent Bus agent ([№D23](DECISIONS.md#D23)), `#memex@<host>` on this host ([№D10](DECISIONS.md#D10)). The bus is used in two directions: as a **surface**, where other agents add and ask, mirroring the API; and as **transport**, through which the connectors receive mail, messages and file changes and through which memex asks `#ai`.

**Agent Bus is a required component of memex** ([№D37](DECISIONS.md#D37)). Generic, reusable building blocks belong to Agent Bus; what is specific to memex is memex's own agent and code ([№D47](DECISIONS.md#D47)). The split is the table [below](#built-on-agent-bus).

## MVP slice

- The agent is served and kept alive by the Agent Bus runner, and answers the usual "what can you do" and status questions.
- **Surface**: the API operations are reachable as bus messages with the same results and the same access rules. In the skeleton that is add and search for the admin; with [№H30](DECISIONS.md#H30) every calling agent becomes a principal of its own that by default sees nothing private, and admin operations are not offered to agents. A request that arrives through the bus is answered through the bus on its full return route.
- **Transport in**: every upstream agent delivers to the connector agent of its connector, `#memex/<connector>.in` ([№D45](DECISIONS.md#D45)): mail to `#memex/mail.in`, later chat to `#memex/chat.in` and folders to `#memex/folder.in`. There are no separate queue records; the agent's inbox is the buffer. A connector agent has no process and no token; only `#memex` reads its inbox, as its Maintainer ([№H63](DECISIONS.md#H63)). FileScan cannot deliver to an agent yet; it will, with ticket T-58 ([№Q101](RESOLVED.md#Q101)). memex takes a message, commits it raw in one transaction, then works on it; what the bus loses is recovered from the upstream ([№H29](DECISIONS.md#H29)). An upstream agent may deliver to its source and do nothing else.
- **Transport out**: from the core, calls to the IMAP agent (catch-up from the saved position, the "read" mark), and to FileScan's temporary store for large files. Model calls and fetches are made by the executors, not by the core: `#ai` and `#fetch` admit only the executors that use them ([№H63](DECISIONS.md#H63), [№H5](DECISIONS.md#H5)). Jobs go to the executors as plain sends with the job id as topic, and results come back on the same topic; never as a call; one reader loop in `#memex` dispatches results by job id ([№H61](DECISIONS.md#H61)). Large text for a job travels as a bigfile on the record of `#memex`. A bus request is at most 1 MiB and a fetch answer at most 2 MiB; larger content travels as a bigfile. Every call records its bus message ID ([№H55](DECISIONS.md#H55)).
- **Flow control** ([№D44](DECISIONS.md#D44)): every channel memex sends to or drains is bounded and strict. Senders send until refused, then wait and retry; memex does the same toward its executors and toward `#ai`. Upstreams differ when a connector agent's inbox is full: FileScan keeps trying until its target accepts, mail and chat subscriptions drop the copy and the connector's catch-up recovers it. Proposed bounds, overflow and TTL per channel: [№H62](DECISIONS.md#H62); measured in [№M0](TODO.md#M0), re-thought in [№M23](TODO.md#M23).
- Content received over the bus is inert text.

## Built on Agent Bus

parf: "idea - generic stuff that can be reused (universal building blocks -> AB) / custom memex specific stuff - our own agent/code" ([№D47](DECISIONS.md#D47)). The table is from the AB expert review r1, §2 and §5, which was checked against the Agent Bus code.

| Piece | Where | Why |
|---|---|---|
| Transport, buffers, backpressure | Agent Bus: bounded strict inboxes | a full inbox refuses the send ([№D44](DECISIONS.md#D44)). No dead-letter store there |
| Identity, access lists, custody of credentials | Agent Bus | every memex record is owned by parf and maintained by `#memex` ([№H63](DECISIONS.md#H63)) |
| Mail, chat, folders | Agent Bus upstream agents | exist ([Connectors.md](Connectors.md)) |
| Model calls | Agent Bus `#ai` | exists; two processes today, raised with the executor pools ([№H61](DECISIONS.md#H61)) |
| Fetch with the guard | Agent Bus `#fetch`, enabled as it is | exists with the guard built in ([№H5](DECISIONS.md#H5)); memex keeps its own address check |
| Timers: mail catch-up, lease sweep, daily reset of the limit | Agent Bus schedules | persistent, survive restarts, fire into an inbox |
| Ops alerts: failed jobs, limit reached, connector errors | Agent Bus `#eventlog`; `#memex` posts alert-level ones through `#telegram/<owner>` | named logs with severities; a subscription cannot target a person, so memex posts itself, to a chat parf picks |
| Large payloads | Agent Bus bigfiles | for originals above the message limits |
| Web search | nothing exists | an online model through `#ai` is tried first ([№Q98](QUESTIONS.md#Q98)) |
| Item database, ingest, dedup | memex | durable state with transactions |
| Job table, leases, retries, parked jobs | memex | Agent Bus locks are in memory, have no fencing and are released by a restart: not leases. Its key-value store has no lease rules |
| Budget: reserve and settle, daily limit | memex | Agent Bus reports cost per answer but has no per-caller or daily budget |
| Secret scan, masked text, quarantine | memex | a shared scanner is a later idea |
| Access to items, search | memex | |

**Things that fight how Agent Bus is meant to be used** (§6 of the review), and so are not done: executors as runner pools that call other agents; locks or receipts used as leases or delivery guarantees; imitating RAG for FileScan; a broad `@owner` on connector inboxes; subscriptions made by an AI session or a person; two plain readers on one inbox.

**Changes to Agent Bus itself**, decided by the Agent Bus team (2026-12-01; [DECISIONS.md](DECISIONS.md#decided-by-the-agent-bus-team)):

- **P1, yes:** FileScan will deliver to an agent that confirms each change (ticket T-58). The folder connector waits for it.
- **P2, no:** no bus token for runner pools. Executors are fixed pools that serve themselves; the size is tuned by a reload. This is the gap with "on-demand" in [№D42](DECISIONS.md#D42).
- **accept-from, accepted (ticket T-60):** a sender allow-list on `#imap/*` subscriptions, patterns `*@domain` and exact addresses; memex sets the patterns, the mail agent filters ([№D49](DECISIONS.md#D49)).
- **P3, later:** a web search agent; provider and key are parf's decision.
- **P4, accepted in principle (ticket T-59; impact audit first, code after):** "allow" will grant only sending, and reading an agent's inbox will be limited to the agent, its Owner and its Maintainers. Until it lands the plan uses today's rule: every name on an agent's allow list can also read that agent's inbox.

### Access lists, record by record

parf's rule, as relayed by the Agent Bus expert: "optimal ACL, at least good enough: no extra rights where they are not needed, but give them where they are". The table is from the AB expert review r1, §3.4. Behind it: an answer is a send, so a caller must admit whoever answers it; "allow" grants sending and reading; a Maintainer manages a record, reading included; parf, as Owner, manages every record anyway; and no memex record ever carries `*` or `@owner`. Placeholders such as `#imap/<account>` stand for this host's instances; the same table with the real record names is in the git-ignored `Deploy.md` ([template](Deploy.md.dist)).

| Record | Allow | Maintainers | Why each grant |
|---|---|---|---|
| `#memex` (core) | the executors `#memex/triage`, `#memex/enrich`, `#memex/research`; `#imap/<account>`; later each surface caller by name ([№H30](DECISIONS.md#H30)) | none | executors send results back; `#imap/<account>` answers the catch-up and "seen" calls |
| `#memex/mail.in` | `#imap/<account>` | `#memex` | the forward is a send; `#memex` drains the inbox and creates the subscription as Maintainer |
| `#memex/folder.in` | `#filescan/memex` | `#memex` | FileScan's delivery is a send; `#memex` drains it and answers FileScan |
| `#memex/chat.in`, later | `#telegram/<owner>`, `#slack` | `#memex` | the same pattern |
| each executor | `#memex`; plus `#ai` (all three call it); plus `#fetch` on `#memex/research` only | none | `#memex` sends jobs; the answers of `#ai` and `#fetch` are sends |
| `#ai` (or a separate `#ai/memex`) | add only the executors that call models, not `#memex` | not ours | the core makes no model call |
| `#fetch` | add only `#memex/research` | not ours | fetching stays out of the core, so the core needs no outbound grant |
| `#imap/<account>` | add `#memex`; destructive operations stay off | not ours | list, search, read, mark and flag; no copy, move or delete |
| `#filescan/memex` | add `#memex` with the read role | not ours | the read role allows subscribing; the same entry admits large-file downloads |

Every memex record carries the tag `memex` and none is Personal ([№D46](DECISIONS.md#D46)). Known limit today: because "allow" also grants reading, every name on an agent's allow list could read that agent's inbox; for example `#ai` on an executor's list could take its jobs. Ticket T-59 (P4, above) will narrow that; until then the plan lives with today's rule.

**Host configuration** is not development and not a question for parf: when a step needs it, memex asks the Agent Bus team with the exact record names and sizes, and the Agent Bus team carries it out.

- enable `#fetch` (before the link connector, [№M8](TODO.md#M8); tried in [№M0](TODO.md#M0));
- lower the bound of `#memex/mail.in` from 1000 to 250 ([№H62](DECISIONS.md#H62));
- admit `#memex` on `#telegram/<owner>` for alerts, once parf has picked the chat;
- set every access list as in the table above; first of all, for `#memex/mail.in` drop `@owner` and keep `#imap/<account>` ([№M3](TODO.md#M3));
- make `#memex` a Maintainer of every connector agent, and let it create the subscriptions ([№M1](TODO.md#M1), [№M5](TODO.md#M5));
- raise `#ai` processes and memory with the executor pools, or add an `#ai/memex` instance with its own key limit ([№M22](TODO.md#M22));
- give the subscribing agent a direct role on each `#filescan/*` instance, and admit the large-file downloader ([№M7](TODO.md#M7)).

## Already have

- From the hand-over notes of 2026-12-01: the Agent Bus runner `#runner/<user>@<host>`; shared packages in `~/.local/share/agent-bus/agent.d/`, where a package directory may be a link to a checkout; an agent can run as a kept process with its own token; a TypeScript client library in the Agent Bus repository.
- The upstream agents listed in [Connectors.md](Connectors.md).
- Registered: the mail connector agent `#memex/mail.in@<host>`, with `#imap/<account>` folder `<folder>` subscribed ([№D45](DECISIONS.md#D45)). Bundled with Agent Bus but disabled: `#fetch`. Not there: the other memex agents. Known snag from the same notes: `#filescan/memex` refused a status request from the wiki session for lack of a direct role, so the memex agents must be admitted there explicitly.

## Data

- **Needs:** an agent record and token for `#memex@<host>`; admission on each upstream agent it subscribes to, and the upstream agents' admission on memex's own access list.
- **Defines:** nothing in the database. On the bus: the records of the memex agents, all named `#memex/NAME@host`: the core `#memex`, the connector agents `#memex/<connector>.in`, the executors `#memex/triage`, `#memex/enrich`, `#memex/research`; each with its access list, roles, inbox bound and overflow ([№H62](DECISIONS.md#H62)).
- **Settings:** none of its own. The bus names it uses are installation settings of [Core.md](Core.md); roles and scopes of callers belong to [Access.md](Access.md).
- **Secret names:** the agent's bus token, handed to the Agent Bus runner once and held by it ([Secrets.md](Secrets.md)).

## Interfaces

Outside: bus messages. Inside: calls [Api.md](Api.md) for the surface; passes transport messages to [Connectors.md](Connectors.md); serves [Models.md](Models.md) as its way out.

## Depends on

Two halves with different places. The **transport** half (sending, receiving, draining the connector agents' inboxes) depends only on [Core.md](Core.md) and sits below [Connectors.md](Connectors.md) and [Models.md](Models.md), which use it. The **surface** half sits above [Api.md](Api.md) and [Access.md](Access.md).

## Not in MVP

Kept for later in [future/Bus.md](future/Bus.md).

- Running without Agent Bus is not planned any more: superseded by [№D37](DECISIONS.md#D37); the older item is kept in FUTURE under a superseded note.
- More than one memex agent on a host; talking to a memex on another host.
- Using the bus's key-value store or locks for memex's own state. (Schedules are used: see the table above.)
