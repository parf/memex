# Chat Commands

Commands for Telegram and Slack. The owner and `reply_authors` can use them;
everyone else's messages are stored as items.

## Search and Ask

| Command | What it does | Cost |
|---------|-------------|------|
| `search <query>` | Find items by keyword or meaning. Also: `find`, `s`, `найди`, `поиск` | ~$0.001 |
| `ask <question>` | Answer from your saved items. Also: `?` | ~$0.01–0.03 |
| `more` | Next page of search results | — |

## Save and Review

| Command | What it does |
|---------|-------------|
| `note: <text>` or `+ <text>` | Save a note without research |
| `status` or `today` | Spend, limit, running research, saved count |
| `recent [n]` or `list` | Last saved items (default 10) |
| `research list` | Open and recent research requests (also `research runs`); to research the word itself, quote it: `research "list"` |
| `help` | List commands |

## Reply Commands

Reply to a memex message with:

| Command | What it does |
|---------|-------------|
| `deep` | Start deep research. Shows the estimate first (up to $1.00 by default), starts on `yes` | varies |
| `again` | Re-run research | — |
| `archive` | Archive the item | — |
| `undo` | Undo within 10 min: archive a saved item and drop its queued jobs, or stop research before its first paid call | — |
| `star` | Star the item | — |
| `rewrite` | Rewrite the item. Shows the estimate first, starts on `yes`. On a rewritten item it rewrites the current text; undo brings back the original | varies |

When research finds that a request's name means 4 or 5 different things, memex asks "I found 5 different "…". Which one?" with one numbered line and link each. Reply with the numbers to research those, e.g. `2` or `1 3`. With 2 or 3 things it researches each without asking; with more than 5 it asks you to narrow the request.

Admins: `research mixed` lists stored reports whose text says the subject is ambiguous, with the phrase found. It only lists.

## What a Plain Message Does

Not every message is a command. A short message or a link alone triggers
research; longer text is saved as a document; small talk (like "ok", "thanks",
"yes") gets a "Not saved" reply.

## What Is Never Stored

- Commands — they are answered and written to the audit, but never saved as items.
- Small talk — "ok", "thanks", "yes", "nope" and similar.
- Memex's own replies — echo prevention keeps them out of storage.

## Access

- **Private chat** (`replies: all`): all commands work for the owner, or for
  users in `reply_authors` if set.
- **Group chat**: in a group, only `reply_authors` may use commands, and only
  `note` and `help`; `search`, `ask`, `status`, `recent`, `more` and replies to
  memex's posts belong in the private chat. When `reply_authors` is empty,
  nobody can use commands in a group.
