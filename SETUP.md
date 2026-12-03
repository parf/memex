# Setting up memex

memex runs as Agent Bus agents under an Agent Bus runner on one host. You need: a running Agent Bus with
a runner, Bun, and the bus agents `#ai` (model calls) and `#fetch` (web pages). Mail, chat and folder
sources each need their own bus agent (`#imap/<account>`, `#slack` or `#telegram/<owner>`, `#filescan/<name>`).
memex never holds a provider key or a password: every model call goes through `#ai`.

`<realm>` below is your Agent Bus realm (the part after `@` in your bus names).

## 1. The agents

| Bus name | What it does | Package |
| --- | --- | --- |
| `#memex@<realm>` | the core: database, API, job queue, connector inboxes | this checkout |
| `#memex/triage@<realm>` | first look at new items (route, category) | this checkout |
| `#memex/enrich@<realm>` | summaries, vectors, query vectors | this checkout |
| `#memex/research@<realm>` | research runs and page fetches | this checkout |
| `#memex/web@<realm>` | the local endpoint: web screens, HTTP API, feed | `packages/memex-web` (needs host network) |
| `#memex/mail.in`, `#memex/folder.in`, `#memex/chat.in` | inboxes the connector agents send into | (records only) |

Build the web package first: `bun install && bun run build:web` (a runner package sees only its own
directory, so `packages/memex-web` holds one built file). Rebuild it after every update.

Install the packages into your runner and register the names. The core needs about 2 GB of memory. The
executors need no network of their own: they reach the web only through `#ai` and `#fetch`.

Allow sends:
- the executors may send to `#ai` (and research to `#fetch`); the core may send to the executors;
- each connector agent may send to its memex inbox, and `#memex` may read from it;
- `#memex` may write to `#eventlog` (alerts) if you use it.

Admin commands are listed in `agent.json` with the role `memex_admin`, so bus help shows them only to
the Owner, Maintainers and holders of that role. memex itself treats a person on the bus as the owner
and every agent as a principal with its own scope.

## 2. Settings (runner config of `#memex`)

| Key | Meaning | Default |
| --- | --- | --- |
| `owner` | the user who owns the items | `owner` |
| `daily_cents` | hard daily limit on paid calls, in US cents | 100 |
| `triage_model`, `research_model`, `text_model`, `embed_model` | model ids as `#ai` knows them | see `agent.json` |
| `imap_agent`, `mail_folder` | the mail source; without them there is no mail source | none |
| `mail_external_models` | may mail go to external models (summaries, research)? asked once, when the mail source is made | false |
| `backup_keep` | daily backups kept | 7 |
| `unclear_below`, `junk_days`, `merge_minutes` | folders: triage less sure than this goes to Unclear; Junk is purged after so many days; chat messages of one author this close become one item | 0.6, 30, 5 |
| `ask_buttons` | questions come with buttons (Note, Task, Junk, Research, Purge); needs a chat agent with buttons | false |
| `ask_agent`, `ask_chat`, `ask_per_day` | memex asks you about Unclear items in this chat (one round an hour at most) and posts a daily digest there; reply to a post with note, task, junk, research or purge (allow `#memex` to send to the chat agent) | none, none, 10 |
| `linear` | on `#memex/research`: read linear.app issue links through a `#linear` agent (issue, labels and comments as Markdown), with the usual fetch as fallback; allow `#memex/research` to send to it | false |
| `tinyfish` | on `#memex/research`: read pages through a `#tinyfish` agent (TinyFetch: JS rendered, Markdown), with `#fetch` as fallback; allow `#memex/research` to send to it | false |

Settings may name a secret; they never hold one. memex refuses a setting that looks like a key.

The web package takes `listen` (default `127.0.0.1:7377`) and `allowed_hosts`. Keep it on localhost or a
Tailscale address, never on a public one.

## 3. First steps

```sh
memex status                          # the core answers
memex token issue me admin --label web  # a token for the web screens (shown once)
memex token issue claude-code client  # a token for an AI client; it sees nothing private until:
memex scope claude-code private
memex add "first note"
memex search note
```

MCP (e.g. Claude Code): `claude mcp add memex -e MEMEX_TOKEN=<client token> -- bun <checkout>/bin/memex-mcp.ts`.

Private feed: `memex token issue feeds reader`, then `memex scope feeds private`; give the token to your
feed reader as the password of basic authentication for `http://<listen>/feed.xml`.

Desktop capture: bind `memex capture` (or `memex capture --research`) to a keyboard shortcut.

## 4. Sources

Mail, chat and folder sources start with **external models off**: nothing from them goes to a model until
you say so. Add a folder source:

```sh
memex source add notes folder --external-models no --accepts-research no \
  --settings '{"filescan_agent":"#filescan/notes@<realm>","root":"notes"}'
```

In a chat source, a message that is only a link, or only a name or short phrase (up to six words, not a
reply, not "ok"/"thanks"), starts research; the same author's next lines within `merge_minutes` are added
to it. Turn this off with `"short_research": false` in the source settings.

Then subscribe `#memex/folder.in@<realm>` to that FileScan agent. A first load of many items waits for
your go: `memex confirm estimate <id> yes` (see `memex status`).

## 5. Backups

`#memex` makes a daily backup into its work directory (readable by its user only), checks that it
restores, and reports the check in `memex status`. Keep backups out of Git and synced folders.
