# Memex Knowledge Base

A live, semantic, AI-backed knowledge base for teams or localhost.

- **Automatic updates:** Memex collects email, chats, tasks, documents, links, folders and code, and keeps them up to date as sources change.
- **AI help:** AI summarizes items, identifies topics, links related items and spots duplicates. Answers point to their sources.
- **Your call:** AI makes suggestions. People decide what to keep and how to organize it.
- **Privacy:** Keep each item private, share it with a group or open it to the whole team.
- **Where it runs:** Use Memex on one laptop or a team server, on Linux or macOS.
- **Ways to use it:** Open the web app, run `mmx` or use the browser extension or desktop popup. AI agents connect through MCP.
- **Status:** The first version is still in progress and hasn't been released. It uses TypeScript, Bun and a built-in PostgreSQL database.
- **License:** Free to use, modify and share for non-commercial purposes. Commercial use requires a separate license.

## What Memex is

Memex Knowledge Base is a shared memory for a team. Everything a team learns passes through mail, chat,
task trackers, documents and conversations with AI agents, and most of it is lost there: buried in a
thread, closed with a ticket, or known to one person. Memex collects that flow into one place and turns
it into knowledge that anyone on the team, or any AI agent working for the team, can find and build on.

**It is live.** Nobody has to file things by hand. Memex connects to the places where work already
happens and takes in new items as they arrive, and it keeps them in step with their sources: when a task
changes or a thread gets a reply, the stored item changes too. Material that is old or resolved
gradually counts for less, so what comes up first is what still matters. You can also hand it something
directly: a link, a file, a folder, a whole mailbox or a code repository.

**It is semantic and AI-backed.** Memex stores items by what they mean, not by where they were filed. AI
does the work a good librarian would do on every item: it writes a short summary, decides what the item
is about, connects it to related items in both directions, recognizes duplicates and ranks results by
relevance. When you ask a question, the answer comes from the stored knowledge and points to its
sources. The AI prepares and suggests; people curate and decide.

**It is shared, and it works just as well for one person.** Each item is private, visible to a group, or
open to the whole team, and everyone sees exactly what belongs to them. The same system runs on a single
laptop with one user and a local database, or on a server for a team. That makes it easy to start alone
and bring others in later.

**It is a tool for people and for AI alike.** People use a web interface, a command line, a browser
extension and a small desktop popup for instant lookup and capture. AI agents use it through MCP, with
the same abilities: add knowledge, search it, retrieve it with sources. It can also publish feeds of
what it knows, privately or in public.

The name comes from Vannevar Bush, who in 1945 described the "memex": a device holding all of a person's
books, records and communications, linked by trails of association so that anything could be recalled
quickly. Memex Knowledge Base applies that idea to a team, with AI doing the linking.

## Status

MVP in progress, for one owner on one host. It runs as a set of [Agent Bus](https://parf.dev/agent-bus/)
agents, written in TypeScript on Bun, with an embedded PostgreSQL (PGlite) database. Built and tested so far (not yet released): notes,
links, mail, chat and folder sources; summaries, vectors and related items; research with sourced
reports; search; the `mmx` command (`memex` stays an alias), MCP tools (`mmx_*`) for AI clients, the web screens and a private feed;
backups with a restore check. User guide: [docs/README.md](docs/README.md). Setup: [SETUP.md](SETUP.md).

## Platforms

Linux and macOS.

## License

[PolyForm Noncommercial License 1.0.0](LICENSE.md): source-available, free to use, modify and share for
non-commercial purposes. Commercial use needs a separate license from the author: serg@parf.dev.

Required Notice: Copyright Sergey Porfiriev (https://parf.dev)

## Links

- Project: https://memex.work
- Author: https://parf.dev
- Agent Bus (message bus for AI agents, same author): https://parf.dev/agent-bus/
