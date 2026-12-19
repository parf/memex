# Memex Knowledge Base

Memex is a knowledge base with a built-in AI assistant: it does research, identifies ideas,
and rewrites and simplifies documents. It also gives your other AI assistants a memory of your work.
Ask a question in your own words and get an answer you can check against the original emails, chats and notes.

> **Version 1.0.0** — [release notes](https://github.com/parf/memex/releases/tag/v1.0.0). Runs from source ([SETUP.md](SETUP.md)).

![Memex connects related emails, chats and notes so your AI assistant can answer with sources.](docs/images/memex-overview.svg)

- 📥 **Keep up with changes.** Memex picks up new messages and replies automatically.
- 🔎 **Find what you remember.** Search by meaning, even if you’ve forgotten the exact words.
- 🧵 **Catch up on a discussion.** Read a short summary and follow links to related work.
- 📌 **Check the facts.** Go straight to the messages behind an answer.

## An example

**“Why did we move the launch to Friday?”**

You remember the decision, but you’ve forgotten where you discussed it. Ask your assistant.
Memex can find the supplier’s email about a delivery and the team chat about testing.

![The supplier says the parts will arrive Thursday. The team agrees to test them before launching Friday. The assistant explains the delay and cites both messages.](docs/images/launch-example.svg)

If the supplier sends a new delivery date in the same thread, Memex picks up the reply.
You don’t have to update a separate note.

## How it works

### What goes into Memex?

Connect a mailbox or a chat to collect messages as they arrive. You can also add a single
link or file, a whole folder or a code repository. When a task changes, Memex updates
its copy.

### How does it decide what matters?

AI summarizes each item, identifies its topics and links it to related material.
It also flags duplicates. You decide what to keep and how to organize it.

Older information and resolved tasks gradually carry less weight in search results.
That helps the latest launch decision come up ahead of an earlier proposal.

For a bigger question, your assistant can use Memex to research a topic and put together
a report with sources.

### Who can see your information?

The first version is for one person on one computer. The plan for teams is to run Memex
on a shared server and let you choose who can see each item.

- 🔒 **Private** — only you.
- 👥 **Group** — people in a group you choose.
- 🌐 **Team** — everyone on your team.

## Development status

Released: [v1.0.0](https://github.com/parf/memex/releases/tag/v1.0.0). It runs from source ([SETUP.md](SETUP.md)).

AI assistants use MCP, a standard way to connect to tools. The Memex tools (`mmx_*`)
let them add material, search it and retrieve results with sources.

The following features have also been built and tested in development.

- Notes, links, email, chats and folders as sources
- Web pages and a private feed
- The `mmx` command, also available as `memex`
- Backups with a check that the data can be restored

Plans include a browser extension and a desktop popup for quick searches and saving items.

[User guide](docs/README.md) · [Setup](SETUP.md) · [Project website](https://memex.work)

## Technical details

Memex runs on Linux; macOS is planned and not tested yet. It uses
[Agent Bus](https://parf.dev/agent-bus/) to pass messages between AI agents. It’s written in TypeScript, runs on Bun and includes a built-in
PostgreSQL database (PGlite).

## License

The source code is available under the [PolyForm Noncommercial License 1.0.0](LICENSE.md).
You can use, modify and share it for free for non-commercial purposes.

Commercial use requires a separate license from the author. Contact serg@parf.dev.

Required Notice: Copyright Sergey Porfiriev (https://parf.dev)
