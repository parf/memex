# Connectors

Added by [№D4](DECISIONS.md#D4) on top of the 15 approved subsystems; before it, ingest contained the connectors. Part of [the MVP plan](README.md). Hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

Every ingest channel is a connector: a code module that knows one kind of upstream, has its own settings, and hands candidates to ingest. A connector is treated as a third-party module even when it lives in our repository and uses our API: ingest never contains upstream knowledge, and a connector never reaches into the database. One configured connector is a **source**.

## MVP slice

**The contract every connector meets.** It is not designed first: the folder and mail connectors are built, and the contract is then drawn from what the two share ([№H53](DECISIONS.md#H53)). What it is expected to say:

- A connector declares what it is: a name, the settings it takes, the secret names it needs (not values), and what it can do (receive pushes, catch up after a gap, follow edits and removals).
- It can be configured several times: each **source** has its own settings, owner and default visibility, and is enabled or paused by itself.
- It turns what arrives into candidates with a stable source key, and reports the sender as data, without judging it: every upstream is responsible for what it delivers, and memex, the end consumer, trusts it ([№D49](DECISIONS.md#D49)). It says whether the candidate carries the source's research marker (a plain check, no model), and who could see it upstream.
- It tells the upstream "received" only after ingest answers "stored" ([№H29](DECISIONS.md#H29)).
- It reports its state: position reached, last run, counts, last error (short, without content). The saved state has a format version ([№H58](DECISIONS.md#H58)).
- It can be tested before it is saved: "try these settings and show the first items".
- It never starts paid work in bulk by itself: a first load or a backlog is stored, announced with a count, and enriched only after the admin confirms an estimate ([№H24](DECISIONS.md#H24)).
- It fails alone: a broken connector does not stop the others.

**The connectors of the MVP**

| Connector | Upstream | Source key | Notes |
|---|---|---|---|
| **folder** | a FileScan instance sends every new, changed and removed file of one directory to the folder connector agent `#memex/folder.in`, whose inbox memex drains. Gap: FileScan delivers only to a queue or to RAG today, and no queue records are used ([№D45](DECISIONS.md#D45)), so this waits for the Agent Bus change that lets FileScan deliver to an agent and resend until memex confirms "stored" (ticket T-58; [№Q101](RESOLVED.md#Q101)) | folder plus path inside it | Small text files arrive whole; larger ones are downloaded from FileScan's temporary store, and one that expired there is stored as "content unavailable" while FileScan is asked to scan again. A removed file archives its item. On first connection FileScan sends the whole directory. Changes wait a short settle time, so a file saved five times is enriched once. The exclude list is required ([Secrets.md](Secrets.md)). Research requests are not accepted from a folder by default |
| **mail** | a subscription on an `#imap/*` agent forwards each new mail to memex | mailbox, folder validity and message number ([№H40](DECISIONS.md#H40)); the Message-ID is data only | A forward is sent once and never repeated, so the connector also catches up at start and on an Agent Bus schedule, in date windows deduplicated by UID, because the IMAP agent has no query by UID range ([№H40](DECISIONS.md#H40)). A forward is one warning line and then the raw mail with all its headers. **A mail above 256 KiB is not forwarded at all**: catch-up finds it and memex gets it in parts, the large part as a bigfile. **memex judges no sender**: whatever the mail agent forwards is trusted for this source; the mail server is responsible for spam and SPF. Which senders are forwarded at all is a filter on the Agent Bus subscription: accept-from, patterns such as `*@domain` and exact addresses, Agent Bus ticket T-60, accepted; until it is live the subscription's existing filter over sender address and subject approximates it ([№D48](DECISIONS.md#D48), [№D49](DECISIONS.md#D49)). Recipients are recorded. Catch-up reads without marking; a mail is marked read after it is stored, and nothing relies on that mark |
| **chat** (Slack, Telegram) | a subscription on `#slack` or `#telegram/*` forwards messages of one channel or chat | the message's own ID in that chat | The forward is text only, with author, chat and thread or reply; no files. **Edits and removals are not forwarded** by the Slack and Telegram agents, so an item keeps the text it arrived with (AB expert Q&A r2, §6). A full inbox drops the copy; Telegram replays what arrived while it was down, Slack does not. Membership of the chat is recorded |
| **link** | a web address, added by a person or an agent from any surface; also asked internally to "fetch this address into an item" | the canonical URL, across sources ([№H45](DECISIONS.md#H45)) | The page is fetched once through `#fetch` ([№H5](DECISIONS.md#H5)); readable text becomes the body, the fetched page is the original. Kept with it: the fetch time, and the `Last-Modified` and `ETag` headers if sent; a refetch is a conditional request with them, and "not modified" changes nothing ([№D38](DECISIONS.md#D38)). Adding a link starts research on it; the run's results come back through the generic ingest ([№D38](DECISIONS.md#D38)). The same address again returns the existing item without a new fetch. A failed fetch is retried a few times with growing pauses, then the item says "could not be fetched" |
| **note** | text added from any surface | the add's own ID from the surface that received it | An add delivered twice is one item; the same text added again on purpose is a new one. Also how a bare research request such as "research X" arrives |
| **research** (internal) | the AI Research Assistant | run plus reference address, or run plus "report" | How the references and the report of a research run enter ingest. Not a source to add |

**Adds from all surfaces go through one note source and one link source**, with the surface recorded on the item; trust comes from the caller's role ([Access.md](Access.md)). There is not one source per surface.

A link inside a mail or message arrives through the mail or chat connector, not the link connector. Who notices it and asks for the fetch is open ([№Q96](QUESTIONS.md#Q96)).

**Every fetch is guarded** ([№H32](DECISIONS.md#H32)): the host name is resolved once, every address is checked, the connection goes to the checked address; private, loopback, link-local and tailnet addresses are refused, again after each redirect; caps on bytes, time and redirects; nothing is fetched for an untrusted item. The bundled `#fetch` agent already does all of this ([№H5](DECISIONS.md#H5)); memex adds its own check of the address before asking. The fetch itself is a job of the research executor, not of the core, so the core needs no grant on `#fetch` ([№H63](DECISIONS.md#H63)). A fetch answer is at most 2 MiB; a larger original comes as a bigfile or in parts. Each fetch is counted in the usage record.

Which upstreams are connected first: [№Q92](QUESTIONS.md#Q92).

## Already have

- Upstream agents on this host (from the hand-over listing of 2026-12-01): five `#imap/<account>` agents (one per mailbox), `#slack`, `#telegram/<owner>`, `#filescan/memex`, `#filescan/mdhouse`.
- Mailbox `<mailbox>` routed by a server rule into its own folder on `#imap/<account>`, subscribed to `#memex/mail.in`. Which mailbox and which instances: `Deploy.md` ([template](Deploy.md.dist)).
- `#filescan/memex` watching the wiki, with the wiki's secrets directory, its raw sources and its log on its exclude list (the wiki's `AGENTS.md`).
- **From the Agent Bus documentation, not yet tried by memex; each is confirmed in [№M0](TODO.md#M0):** an IMAP forward goes to an agent (here the mail connector agent `#memex/mail.in@<host>`, registered and subscribed), carries the mail text up to 256 KiB, is sent once, and replays no older mail; the IMAP agent can list and search mail and mark it. FileScan sends to a queue or to RAG only and refuses any other agent ([№Q101](RESOLVED.md#Q101)), resends what was not confirmed, and carries text inline up to 32 KiB.
- Each connector has a connector agent, `#memex/<connector>.in`, and that agent's inbox is the connector's buffer ([№D45](DECISIONS.md#D45), [№D44](DECISIONS.md#D44)): bounded, strict, drained by memex as fast as ingest stores. Sizes follow what the upstream does when refused ([№H62](DECISIONS.md#H62)).
- `#fetch` is bundled with Agent Bus and disabled until enabled, which memex asks of the Agent Bus team ([Bus.md](Bus.md#built-on-agent-bus)). Not there: the folder and chat connector agents.

## Data

- **Needs:** for bus-based connectors, the name of the upstream agent and the right to send to it and to be sent to by it; for a folder, an existing FileScan instance for that directory, set up with the exclude list ([№Q91](QUESTIONS.md#Q91)).
- **Defines and writes:** sources, their settings and their state; the IDs of the subscriptions it created on upstream agents. It is responsible for large files in transit until they are stored.
- **Settings, per source:** the upstream agent; the mailbox folder, chat or directory; a filter; owner and default visibility; for mail, the accept-from patterns that memex sets on the upstream agent's subscription (the filter runs there, [№D49](DECISIONS.md#D49)); default tags; the exclude list (folders); "research requests accepted" and the research marker; "external models allowed", asked explicitly when the source is added, off by default for mail, chat and folder sources and on for the note and link sources ([№H34](DECISIONS.md#H34)); which enrichers run; priority (adds before backfills). Kept in the database ([№H9](DECISIONS.md#H9)).
- **Secret names:** none held by memex in the MVP ([№H3](DECISIONS.md#H3)). The upstreams' credentials stay with their upstream agents and are listed in [Secrets.md](Secrets.md).

## Interfaces

- To ingest: a candidate with its trust verdict; "stored" comes back.
- To the bus surface ([Bus.md](Bus.md)): messages taken from the connector agents' inboxes are passed to the source they belong to.
- To the API ([Api.md](Api.md)): sources list, add, test, pause, resume, sync, reset position; the add operations.
- Internal: "fetch this address into an item", used by the AI Research Assistant.

## Depends on

[Core.md](Core.md), [Ingest.md](Ingest.md), the transport half of [Bus.md](Bus.md), [Secrets.md](Secrets.md) for the exclude list; the link connector also on `#fetch` ([№H5](DECISIONS.md#H5)).

## Not in MVP

Kept for later in [future/Connectors.md](future/Connectors.md).

- More upstreams: JMAP, Google Drive. Under [№D37](DECISIONS.md#D37) they come as Agent Bus agents; connectors that go around Agent Bus are superseded, and kept in FUTURE under a note.
- Trackers (Linear, Asana), database tables, RSS and Atom, a site spider, codebases.
- Connectors installed from outside our repository. The contract is written so that this needs no change to ingest.
- A settings file that travels with a project.
- Replies to senders.
