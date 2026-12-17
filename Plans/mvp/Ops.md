# Ops

Subsystem 15 of [the MVP plan](README.md). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

Everything that makes memex installable and keeps it running: installation, settings files, backup, the audit log, status, and the project site and documentation. The install steps are in [SETUP.md](../../SETUP.md).

## MVP slice

- **Install on this host, from the checkout**: code in `~/src/memex/`, linked into the runner's package directory so a reload picks up a pull; one package at the repository root, declared as instances `memex/core` (`#memex@<host>`), `memex/triage`, `memex/enrich`, `memex/research` with the plain `memex` entry disabled ([№H61](DECISIONS.md#H61)); data in `~/var/memex/`, a symlink to the work directory of `memex/core` ([№Q102](RESOLVED.md#Q102)). No npm package and no macOS in the MVP ([№H21](DECISIONS.md#H21), [№H22](DECISIONS.md#H22)). Written down as steps a second host could follow.
- **Settings**: one file per installation, no secret values in it.
- **Backup** ([№H56](DECISIONS.md#H56)): a dump made by the database itself, asked for from inside the memex process, never a copy of files under a running database. A scheduled check restores the latest backup to a scratch place, counts the items, and reports the result in the status. Backups are readable by their user only and never in a Git or synced folder ([№H37](DECISIONS.md#H37)); old ones age out, which is also how a purged item finally leaves them.
- **Schema upgrade** (CEO, 2026-12-16): before a release that changes the schema is reported ready, the upgrade runs on an in-memory copy of the latest backup. The counts of every table that existed before must not change, and the report carries the time and the counts, never content.
- **Status**: one answer that shows each source with its state and its "external models allowed" answer, queue lengths, parked jobs, spending and cost per item, and the last backup check; the same on the bus, in the CLI and on the Status screen.
- **Trace** ([№H55](DECISIONS.md#H55)): the history of every item's events and jobs is kept, with the bus message ID of every call to another agent, so one command can explain one item.
- **Timers and alerts come from Agent Bus** ([Bus.md](Bus.md#built-on-agent-bus)): schedules fire the mail catch-up, the lease sweep, the backup check and the daily reset of the limit; alerts (failed jobs, limit reached, connector errors) are written to `#eventlog` as short texts without content, and `#memex` itself posts the alert-level ones to a Telegram chat through `#telegram/<owner>`, because a subscription cannot target a person; parf picks the chat (AB expert Q&A r2, §7).
- **Audit log**: admin operations (sources, trust lists, settings, confirmed estimates, research runs started or confirmed, scopes widened, positions reset, purges). Each line is written by the API as part of the operation.
- **Logs** go through a redacting logger; error texts are short and without content ([Secrets.md](Secrets.md)).
- **Repository hygiene**: a secret scanner runs before every commit (for example gitleaks); the database, the settings file and backups live outside the checkout.

## Already have

- The public repository `parf/memex` with README, license ([№D19](DECISIONS.md#D19)), notice, ignore rules, and a one-page site deployed to `memex.work` by GitHub Pages; DNS in Cloudflare (from the hand-over notes).
- The Agent Bus runner on this host.
- Open from the hand-over: `http://memex.work/` did not redirect to HTTPS when last checked, and `https://www.memex.work/` failed certificate validation. A recheck, not MVP work.

## Data

- **Needs:** where the data directory and the checkout are; the Agent Bus runner.
- **Defines:** the settings file, backups and the backup check, the audit log, logs.
- **Settings:** backup place, frequency and number kept; log level.
- **Secret names:** for the site's DNS, `CLOUDFLARE_API_TOKEN`; for a later npm publish, `NPM_TOKEN`; both in environment files whose places are in `Deploy.md` ([template](Deploy.md.dist)). Neither is needed to run the MVP ([Secrets.md](Secrets.md)).

## Interfaces

The status and trace operations of [Api.md](Api.md); the Agent Bus runner; the file system.

## Depends on

[Storage.md](Storage.md), [Core.md](Core.md).

## Not in MVP

Kept for later in [future/Ops.md](future/Ops.md).

- Packaging and installation from npm; macOS.
- Export of everything in open formats; retention rules.
- Metrics over time and alerts.
- Documentation on the site beyond the README.
