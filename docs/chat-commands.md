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
| `recent [n]` | Last saved items (default 10) |
| `help` | List commands |

## Reply Commands

Reply to a memex message with:

| Command | What it does |
|---------|-------------|
| `deep` | Start deep research |
| `again` | Re-run research |
| `archive` | Archive the item |
| `undo` | Undo within 10 min: archive a saved item and drop its queued jobs, or stop research before its first paid call |
| `star` | Star the item |
| `rewrite` | Rewrite the report |

## Access

- **Private chat** (`replies: all`): all commands work for the owner, or for
  users in `reply_authors` if set.
- **Group chat**: only users in `reply_authors` can issue commands. When
  `reply_authors` is empty, nobody can use commands in a group.
- `search`, `ask`, `status`, `recent`, `more` only answer in the private chat.
  In a group they reply with "Use the private chat."
