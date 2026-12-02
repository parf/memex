# Secrets

Added by [№D8](DECISIONS.md#D8): "мы еще про secrets забыли !!! которые уже есть". Added on top of the 15 approved subsystems. Part of [the MVP plan](README.md). Hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

This page names secrets and where they live. It never contains a value or any part of one, and nothing in memex may either.

## Purpose

Two jobs: know which credentials memex and its upstreams depend on and where each one is kept; and make sure no secret value ever ends up in a setting, a log, a bus message or a page, or in anything memex shows, searches or sends on. A secret that arrives inside content stays only in the untouched original of a held-back item, until the admin purges it.

## MVP slice

**1. An inventory** (below) of every credential the MVP depends on, by name, holder and place, kept in step with the owner's secrets catalog (a page in the owner's wiki).

**2. memex holds one credential of its own**: its bus token. Every upstream credential and the model provider key stay with the agents that hold them today ([№H3](DECISIONS.md#H3), [№H4](DECISIONS.md#H4)).

**3. "Name, never value", with a mechanism behind each promise:**

| Promise | Mechanism |
|---|---|
| no secret in a setting | a setting may name a secret (variable name and where it is kept); settings are validated when saved, and a value-shaped string is rejected |
| no secret or item text in a log | every log line goes through a redacting logger; error texts are short and carry no content |
| no secret can be committed | a secret scanner runs before every commit in the repository (for example gitleaks), and the database, settings and backups are outside the checkout |
| no secret in a bus message | memex sends item references over the bus, not settings; nothing it sends is built from a credential |

**4. Keeping secrets out of what is ingested** ([№H35](DECISIONS.md#H35), [№H51](DECISIONS.md#H51)):

- **A written-out exclude list for folders**, applied twice: it must be set on the FileScan instance when the folder is set up, and the folder connector checks every path again and refuses what matches. The default list: environment files (`.env` and its variants), key and certificate files (`*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`), `.npmrc`, `.netrc`, `.git/`, `.ssh/`, `.gnupg/`, any directory named `secrets`, the user's own secrets directory under `~/.config`, and tool configuration that carries keys such as `~/.claude*`. `#filescan/memex` already excludes the wiki's secrets directory.
- **A simple scan before storing**: every arriving text is checked for secret-shaped strings (key formats, "password:" lines, private-key blocks). **The original is never changed.** A hit produces a masked derived text, and only that goes to models, search and display. An item with a real hit is held back (quarantine) for the admin, who releases or purges it. Each item records the version of the patterns it was scanned with; when the patterns change, a free re-scan job goes over what is stored. Simple on purpose: it catches the obvious, not everything.
- **No external model by default**: content from mail, chat and folder sources goes to a model provider only where the admin allowed it for that source ([№H34](DECISIONS.md#H34)).
- **Purge**: an admin operation that removes one item everywhere memex keeps it: the item, all its originals, derived texts, the full-text entry, vectors, enricher results, its links in other items, its job history and its references in the usage record. Backups keep it until they age out; copies on the bus side are outside memex's reach ([Data.md](Data.md#on-agent-bus)).

**A forged sender is accepted by design** ([№D48](DECISIONS.md#D48), [№D49](DECISIONS.md#D49)): every upstream is responsible for sender and spam, and memex, the end consumer, trusts what it delivers; memex checks no SPF or DKIM and keeps no sender list. Which mail reaches memex is the accept-from filter in the Agent Bus mail agent (ticket T-60, accepted; a regular-expression filter until it is live). So whatever a source may cause (paid enrichment, a research run by the marker where the source accepts research) can be caused by anyone the upstream lets through. The limits that remain are the source's own settings, the daily limit, the caps per research run and the fetch guard.

**5. Backups** are readable by their user only and never in a Git or synced folder ([№H37](DECISIONS.md#H37)).

**6. Proof, not a promise**: canary values (made-up strings that look like secrets) are planted in a test mail, in a file the exclude list should stop, in a file it should not, and in a setting. Afterwards the database, the logs, a backup and what memex sent over the bus are searched for them. The expected result: the canary is in no derived text, full-text entry, vector, enricher result, setting, log line or bus message; it is found only in the original of an item that is held back, and after a purge nowhere in the database, while a backup made before the purge keeps it until it ages out. Real secrets are never read for this check; where a real one must be ruled out, its holder compares hashes.

## Already have

**The existing pattern on this host, four places** (the real paths are in the git-ignored `Deploy.md`, [template](Deploy.md.dist)):

| Place | What it is | Rule |
|---|---|---|
| a secrets directory in the owner's wiki | private notes with credentials and connection codes; readable by their user only, outside Git, never indexed | pages may only point to a file there |
| the owner's secrets catalog | the searchable index: what each secret is and where it lives, never the value | every secret gets a row; the page is indexed |
| a per-user secrets directory of environment files | environment files read by launchers; a directory readable by its user only | a project reads from there instead of keeping its own copy |
| Agent Bus agents | each agent holds its own credential, in its record's Secret or in the Agent Bus runner's environment for it; the names can be listed by asking the agent, the values cannot | other agents ask the holder to act, and never get the key |

Planned in the wiki's own rules, not by this plan: the wiki moves to its own Linux account, and secrets get encrypted.

**Inventory: what the MVP depends on**

| Needed for | Secret name | Place | memex sees the value | In the catalog |
|---|---|---|---|---|
| memex on the bus | the bus token of `#memex@<host>` | held by the Agent Bus runner for the agent, handed over once; the exact place is recorded in [№M3](TODO.md#M3) | no: the Agent Bus runner gives it to the process | no |
| Mail | `IMAP_USERNAME`, `IMAP_PASSWORD` (or `IMAP_CLIENT_ID`, `IMAP_CLIENT_SECRET`, `IMAP_REFRESH_TOKEN` for OAuth mailboxes) | the Agent Bus runner's environment of each `#imap/*` instance | no | no |
| Slack | `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN` | the record Secret of `#slack@<host>` | no | no |
| Telegram | `TELEGRAM_BOT_TOKEN` | the record Secret of `#telegram/<owner>@<host>` | no | no |
| Folders | none | `#filescan/*` declares no secret | not applicable | not applicable |
| Models, Jev included | `OPENROUTER_API_KEY` | the Agent Bus runner's environment of `#ai@<host>` | no | no |
| Embeddings through RAG (only under the second option of [№Q89](QUESTIONS.md#Q89)) | the Voyage key | unclear: the catalog names `#voyage@<host>`, which is not in the agent listing; `#rag` declares no secret. Cleared up in [№M3](TODO.md#M3) | no | yes, row to correct |
| CLI, MCP clients, syndication readers, desktop capture | tokens made by memex, one per client | each client's own configuration, readable by its user only; memex keeps a hash in its database | only at creation | no |

Rows marked "no" in the last column are missing from the catalog. Adding them is a step of [№M3](TODO.md#M3); the coordinating session writes the catalog rows, this plan does not edit the catalog.

**Existing secrets around the project, not needed to run the MVP**

Listed with their places only in `Deploy.md` ([template](Deploy.md.dist)): the DNS token for `memex.work`, the package-publishing token, and two keys of possible fallback services.

## Data

- **Needs:** the catalog; each bus agent's own list of secret names.
- **Defines:** the inventory above; the default exclude list; the secret patterns and their version; the rules. No stored secret (the hashes of tokens belong to [Access.md](Access.md)).
- **Settings:** the default exclude list for folders; the secret patterns; which hits hold an item back.
- **Secret names:** see the inventory.

## Interfaces

A rule set every subsystem follows; the scan called by [Ingest.md](Ingest.md); the path check called by [Connectors.md](Connectors.md); the purge operation offered through [Api.md](Api.md); checks run by [Ops.md](Ops.md); rows in the wiki's catalog.

## Depends on

[Storage.md](Storage.md) for purge. Nothing else inside memex.

## Not in MVP

Kept for later in [future/Secrets.md](future/Secrets.md).

- A place for credentials that memex's own connectors hold ([№Q95](QUESTIONS.md#Q95)); none exists in the MVP.
- Encrypting stored secrets and backups; a keyring.
- A thorough secret scanner.
- Purging copies on the bus side and in old backups on demand.
- Rotation reminders and expiry dates inside memex (the catalog holds them today).
