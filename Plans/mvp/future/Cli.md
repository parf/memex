# memex FUTURE: CLI

MVP page: [../Cli.md](../Cli.md). What FUTURE is and the rule it follows: [../FUTURE.md](../FUTURE.md). Item IDs (**cli-N**) are anchors used by the coverage map ([COVERAGE.md.dist](COVERAGE.md.dist)).

Post-MVP scope for the `memex` command. parf's notes: "cli tool - insta import from filesystems, g.drive, imap/jmap (general and for cli tool)".

## Instant import

- <a id="cli-1"></a>**cli-1** ❓ №Q47 What does "instant import" cover in the first version? (Older task F.1: "CLI with instant import: file system, IMAP / JMAP, Google Drive".) Choices: a directory tree (Markdown, text, PDF, office files) 🌟; IMAP mailbox or folder 🌟; JMAP (Fastmail, [mail server]: the owner's mail server is [mail server]); Google Drive folder; a Git repository (see №Q48); an export file (Asana / Linear / Slack JSON) 🌟. In the MVP the command hands in links and notes only; import straight from the command, without Agent Bus, is here. The connectors behind it: [Connectors.md#conn-2](Connectors.md#conn-2), [Connectors.md#conn-3](Connectors.md#conn-3), [Connectors.md#conn-4](Connectors.md#conn-4). Source: functionality.md №Q47, functionality.md what follows, the older plan's TODO.md F.1.
  > 💬👾 (2026-12-01) "Without Agent Bus" as the reason for instant import is superseded by [№D37](../DECISIONS.md#D37); the import itself stays wanted, through Agent Bus agents.
- <a id="cli-2"></a>**cli-2** Command names that appear in the older threads: `memex import <path>` for a one-off import (№Q75), `memex quick` for the popup (№Q59, [Desktop.md#desktop-2](Desktop.md#desktop-2)). Source: functionality.md №Q75, functionality.md №Q59.

## Other forms of the command

- <a id="cli-3"></a>**cli-3** A REPL and small CLI tools: the original design lists "cli (REPL)" and "cli-tools" among the front ends. Source: ai-k-db.md task notes.
- <a id="cli-4"></a>**cli-4** Installation from npm and the package name (№Q58) are on [Ops.md#ops-1](Ops.md#ops-1); the quick-lookup window is on [Desktop.md#desktop-2](Desktop.md#desktop-2). Source: [../Cli.md](../Cli.md#not-in-mvp).
