# Setting up memex

For day-to-day web and CLI usage, see the [User Guide](docs/README.md).

memex runs as Agent Bus agents under an Agent Bus runner on one host. You need: a running Agent Bus with
a runner, Bun, and the bus agents `#ai` (model calls) and `#fetch` (web pages). Mail, chat and folder
sources each need their own bus agent (`#imap/<account>`, `#slack` or `#telegram/<owner>`, `#filescan/<name>`).
memex never holds a provider key or a password: every model call goes through `#ai`.

`<realm>` below is your Agent Bus realm (the part after `@` in a qualified bus name). Names are given
with `@<realm>`; memex accepts both the qualified and the bare local spelling, and a deployment switches
to bare names (`#memex`) only at the cutover coordinated with Agent Bus.

## 1. The checkout and the agents

You also need Bun 1.4.5 or newer and the `agent-bus` command on the PATH of whoever runs `mmx`.

1. Get the code: `git clone https://github.com/parf/memex && cd memex`. The checkout itself is the
   runner package of the core and the three executors (`agent.json`, command `./bin/memex.ts`), so keep
   it where your runner can read it.
2. `bun install`
3. `bun run build:web` builds the web package: a runner package sees only its own directory, so
   `packages/memex-web` holds one built bundle and its assets. Rebuild it after every update.
4. Before deploy: `bun run test:smoke` (~2 seconds; in-process PGlite, needs no bus). For the full suite:
   `bun run test:major` (~15 seconds, parallel in-process PGlite).

| Bus name | What it does | Package |
| --- | --- | --- |
| `#memex@<realm>` | the core: database, API, job queue, connector inboxes | this checkout |
| `#memex/triage@<realm>` | first look at new items (route, category) | this checkout |
| `#memex/enrich@<realm>` | summaries, vectors, query vectors | this checkout |
| `#memex/research@<realm>` | research runs and page fetches | this checkout |
| `#memex/web@<realm>` | the local endpoint: web screens, HTTP API, feed | `packages/memex-web` (needs host network) |
| `#memex/mail.in`, `#memex/folder.in`, `#memex/chat.in` | inboxes the connector agents send into | (records only) |

Install the two packages (the checkout and `packages/memex-web`) into your runner under the names above
and register the three inboxes as `--kind=queue` records: a `#name` registered without a kind becomes an
Agent. The steps are the runner's own: see
[one package under several names](https://github.com/parf/ai-agent-bus/blob/main/docs/runner/agents.md#give-one-package-several-configurations)
and "Registering things" in the [command-line guide](https://github.com/parf/ai-agent-bus/blob/main/docs/user/cli.md).
After a change, reload the runner and read what it loaded:

```sh
agent-bus call '<your runner>' --wait 15s reload
agent-bus call '<your runner>' --wait 15s status
```

The core keeps its database under `db/` in the work directory the runner gives it and creates it on the
first start. `#memex/web` keeps sign-in sessions in its work directory (`web-sessions.json`) so restarts
do not sign users out. The executors need no network of their own: they reach the web only through `#ai`
and `#fetch`.

Give the `#memex` entry more room than the runner's defaults in its
[limits](https://github.com/parf/ai-agent-bus/blob/main/docs/runner/configuration.md#limits): `limits.memory`
of `2G` (the core needs about 2 GiB; the default is `512M`), and a `limits.disk` of about four times the
database, because the work directory also holds the 7 daily backups (the default is `1G`; `20G` is a
comfortable start). Above `limits.disk` the runner stops the agent until space is freed and the runner
reloaded. The executors and `#memex/web` are fine on the defaults.

Allow sends:
- the executors may send to `#ai` (and research to `#fetch`); the core may send to the executors;
- each connector agent may send to its memex inbox, and `#memex` may read from it;
- `#memex` may write to `#eventlog` (alerts) if you use it.

Each is one edit of the receiving record's access list ("Changing a record" in the same guide), for example:

```sh
agent-bus manage '#ai@<realm>' --add-to-set-allow '#memex/triage@<realm>'
```

Admin commands are listed in `agent.json` with the role `memex_admin`, so bus help shows them only to
the Owner, Maintainers and holders of that role. memex itself treats a person on the bus as the owner
and every agent as a principal with its own scope.

## 2. Settings (runner config of `#memex`)

| Key | Meaning | Default |
| --- | --- | --- |
| `owner` | the user who owns the items | `owner` |
| `daily_cents` | hard daily limit on paid calls, in US cents | 1000 |
| `triage_model`, `research_model`, `text_model`, `embed_model` | model ids as `#ai` knows them | see `agent.json` |
| `imap_agent`, `mail_folder` | the mail source; without them there is no mail source | none |
| `mail_external_models` | may mail go to external models (summaries, research)? asked once, when the mail source is made | false |
| `backup_dir`, `backup_keep` | backup folder (default `<work>/backups`; empty disables backups) and daily backups kept | `<work>/backups`, 7 |
| `mail_manage_subscription` | let memex list/reuse/create its `#imap/*` forward subscription at startup (off by default) | false |
| `workers` | concurrent jobs in the core | 4 |
| `recategorize_confirm_above_usd` | one-click re-categorize limit in USD; larger runs wait in To confirm | 1 |
| `recategorize_parallel`, `recategorize_pack` | concurrent bulk categorize calls and items packed per call | 8, 20 |
| `max_model_chars`, `max_original_bytes` | max characters sent to a model; max stored original size in bytes | 12000, 5242880 |
| `fetch_sources` | pages read by a research run queued before the upgrade to real research | 3 |
| `research_standard_<key>`, `research_deep_<key>` | real research per depth: `plan_model`, `search_model`, `write_model`, `refs` (pages read), `rounds`, `queries` (first-round searches), `ceiling_usd` (reserved; never spent beyond), `ref_chars`, `write_tokens`, `writer_reserve_usd` (kept back for the writer: no further search or gap check when the rest would not cover it), `search_usd`. A standard run starts at once; a deep run waits for `confirm estimate N yes` | standard: claude-haiku-5.5, perplexity/sonar (or `research_model`), claude-sonnet-5.5, 10, 2, 4, 0.15, writer reserve 0.07; deep: claude-opus-5.5, perplexity/sonar-pro, claude-opus-5.5, 20, 3, 6, 1.00, writer reserve 0.35 |
| `research_memex_min_coverage` | a memex item found by keywords is a research source only when it holds this share of the question's words | 0.6 |
| `search_languages` | the languages the keyword index knows word forms in (codes like `en,ru`, or Postgres configuration names); empty = the owner's languages (`mmx settings languages`), else English and Russian. Exact words always match. A change rebuilds the index at the next start | (empty) |
| `search_weight_a`, `search_weight_b`, `search_weight_d` | the keyword half's weights (0 to 1) of the title and AI title (a), the summary and tags (b) and the body (d), with word forms; all 0 = the keyword search as before (title and body, exact words). Set them from a measured `mmx golden search <set> --kw-weights …` run | 0 |
| `search_keyword_or` | with keyword weights set: when a query finds fewer items with all its words than it asks for, items with at least this share of its words (0 to 1) follow them, counted at that share; 0 = off. Measure it with `--kw-weights a:b:d:or` | 0 |
| `search_keyword_rrf` | the keyword list's share (0 to 1) when it is merged with the vector list; lower keeps a keyword hit from outranking the vector's best. Measure it with `--kw-weights a:b:d/rrf=x` | 1 |
| `search_keyword_ab` | `yes`: with keyword weights set, a keyword hit counts in the rank only when the query's words are in the title, AI title, summary or tags (`--kw-weights a:b:d/ab`) | no |
| `search_keyword_or_strict` | `yes`: the OR fallback only when no item has every word of the query | no |
| `search_keyword_exact` | `yes`: with keyword weights set, the items with the query's exact words come first in their old order (the keyword search as before), the hits only word forms, the AI title, summary or tags found after them | no |
| `search_keyword_tail` | with `search_keyword_exact`: the share (0 to 1) in the rank of those later hits; 0 = the keyword search as before exactly | 1 |
| `search_keyword_or_vec_min` | with `search_keyword_or`: the OR fallback runs only when the vector's best hit is farther than this distance (0 to 1), a weak meaning answer; 0 = always (`--kw-weights …/orvec=x`) | 0 |
| `search_keyword_or_vec_cap` | with `search_keyword_or`: when the vector's best hit is at most this distance (0 to 1), no OR-fallback hit ranks above it; 0 = off (`--kw-weights …/orcap=x`) | 0 |
| `search_tie_vector` | `yes`: equal scores go to the item found by both keyword and meaning, then to the one found by meaning | no |
| `digest_weight` | how much an item's digest (one vector of its title, summary and tags; for the owner's own searches, with the names of their accepted IDEAs too) counts beside its text in search and related items; 0 = the text alone. Set it from a measured `mmx golden search <set> --digest-weights …` run | 0 |
| `unclear_below`, `junk_days`, `merge_minutes` | folders: triage less sure than this goes to the research planner, which decides document, research request or junk (Unclear is only what a person moves there); Junk is purged after so many days; chat messages of one author this close become one item | 0.6, 30, 5 |
| `ask_buttons` | questions come with buttons (Note, Task, Junk, Research, Purge); needs a chat agent with buttons | false |
| `ask_agent`, `ask_chat`, `ask_per_day` | memex posts a daily digest in this chat (it no longer asks about single items); reply to a post with note, task, junk, research or purge (allow `#memex` to send to the chat agent) | none, none, 10 |
| `linear` | on `#memex/research`: read linear.app issue links through a `#linear` agent (issue, labels and comments as Markdown), with the usual fetch as fallback; allow `#memex/research` to send to it | false |
| `tinyfish` | on `#memex/research`: read pages through a `#tinyfish` agent (TinyFetch: JS rendered, Markdown), with `#fetch` as fallback; allow `#memex/research` to send to it | false |
| `web_url` | base URL for item links in chat replies | `http://localhost:7377` |

Settings may name a secret; they never hold one. memex refuses a setting that looks like a key.

**Backup folder safety:** before creating or writing a backup, memex resolves symlinks on `backup_dir` (or its nearest existing parent) and refuses if the path or any parent is inside a **Git checkout** (`.git` directory or file) or a **synced folder** — markers `.stfolder` (Syncthing), `.dropbox` file / `.dropbox.cache/` dir (Dropbox; a `~/.dropbox/` client config directory in `$HOME` is not refused), `.nextcloudsync.log` / `.owncloudsync.log` / `.csync_journal.db` files (Nextcloud/ownCloud), `.gd` file or dir / `.tmp.drivedownload/` dir (Google Drive), `.icloud` file (iCloud), or known root folder names (`Dropbox`, `Nextcloud`, `ownCloud`, `OneDrive` / `OneDrive - …` — OneDrive is recognised by folder name only, `Google Drive` / `My Drive`, `iCloud Drive`, `Library/Mobile Documents`). A refused backup writes no file, removes no existing backup, raises a `backup-failed` alert, and appears in `mmx status` without preventing memex from starting. Symlinked work directories pointing to a safe local folder work normally.

The web package takes `listen` (default `127.0.0.1:7377`) and `allowed_hosts` (default
`localhost,127.0.0.1`). Keep it on localhost or a Tailscale address, never on a public one. The web UI
defaults to **Auto** theme (follows the OS; switchable to Light/Dark/Auto in the account menu) and links
**Help → Documentation** to [docs/README.md](docs/README.md).

## 3. First steps

Put the `mmx` command on your PATH with a link to `bin/memex-cli.ts`, for example
`ln -s "$PWD/bin/memex-cli.ts" ~/.local/bin/mmx` from the checkout (`memex` stays a working alias if you
also link `~/.local/bin/memex`). With more than one checkout, make sure `mmx` on PATH points at the
checkout you mean.

`mmx` is a thin client: it runs `agent-bus call` under your own bus identity, so you must be a user on
the bus (the owner) or an agent that `#memex` allows. It talks to `#memex`; set `MEMEX_CORE` to name
another core, for example `MEMEX_CORE='#memex@<realm>'`.

```sh
mmx status                          # the core answers
mmx token issue me admin --label web  # a token for the web screens (shown once)
mmx token issue claude-code client  # a token for an AI client; it sees nothing private until:
mmx scope claude-code private
mmx add "first note"
mmx s note                          # short form for search (mmx search note)
```

MCP (e.g. Claude Code): `claude mcp add mmx -e MEMEX_TOKEN=<client token> -- bun <checkout>/bin/memex-mcp.ts`.
If you changed `listen`, add `-e MEMEX_URL=http://<listen>` (default `http://127.0.0.1:7377`).
To offer a client only some of the five tools, add `-e MEMEX_MCP_TOOLS=mmx_search,mmx_get` (default: all;
legacy `memex_*` names are still accepted).

Private feed: `mmx token issue feeds reader`, then `mmx scope feeds private`; give the token to your
feed reader as the password of basic authentication for `http://<listen>/feed.xml`.

Desktop capture: bind `mmx capture` (or `mmx capture --research`) to a keyboard shortcut.
It reads the clipboard with the first of `wl-paste`, `xclip`, `xsel` or `pbpaste` that works, and shows the
result with `notify-send` when that is installed. With `MEMEX_TOKEN` set to an add-only capture token
(`mmx token issue hotkey capture`), it posts to `MEMEX_URL` (default `http://127.0.0.1:7377`) over HTTP instead of the bus.

## 4. Sources

Mail, chat and folder sources start with **external models off**: nothing from them goes to a model until
you say so. Add a folder source:

```sh
mmx source add notes folder --external-models no --accepts-research no \
  --settings '{"filescan_agent":"#filescan/notes@<realm>","root":"notes"}'
```

In a chat source, a message that is only a link, or only a name or short phrase (up to six words, not a
reply, not "ok"/"thanks"), starts research; the same author's next lines within `merge_minutes` are added
to it. Turn this off with `"short_research": false` in the source settings.

Chat replies: memex can reply in the chat when it stores an item or finishes research. Set `"replies"` in
the source settings: `all` (every stored message gets a reply), `requests` (only research requests and
results; the default), or `off`.  `replies: all` is intended for a chat with just the owner; its replies
can name private items.  Set `"reply_authors"` to a list of chat user names or ids to limit replies to
those authors; leave it empty (the default) to reply to everyone.  Links in replies point to `web_url`
(default `http://localhost:7377`).

Then subscribe `#memex/folder.in@<realm>` to that FileScan agent, and grant `#memex` maintainer rights on it
so memex can read `status` and notice when FileScan is paused:

```sh
agent-bus manage '#filescan/<name>' --add-to-set-maintainers='#memex'
```

A first load of many items waits for your go: `mmx confirm estimate <id> yes` (see `mmx status`).

### Automatic IMAP forward subscription (`mail_manage_subscription`)

By default `mail_manage_subscription` is `false`, so deploying memex does not touch any existing `#imap/*`
subscription. When enabled, memex runs `sub list` on each enabled mail source in the background after startup,
reuses any existing subscription matching its `folder` and `#memex/mail.in` (never editing or deleting one it
did not create), and creates one only when none exists and either `from` sender patterns, a `filter` regex, or
the explicit wildcard `from: "*"` (all mail in the folder) is configured. Use `from: "*"` **only** for a folder
dedicated to memex alone.

1. **Before switching on (read-only check, as `#memex` sees it):**
   - Check `sub list` from the `#memex` identity (not only from the owner's shell, since `#imap` may scope
     `sub list` by caller) — e.g. inspect the answer `#imap/<account>` gives to `#memex`, or temporarily run a
     read-only `sub list` check as `#memex` — and verify its format matches `parseSubList` in
     `src/connectors/mail-subscription.ts`.
   - **Stop here** if the owner's existing subscription for the folder is NOT visible in `#memex`'s `sub list`
     answer (otherwise record its id in the source's `subscription` setting first so memex refuses to create a
     duplicate, and do not switch `mail_manage_subscription` on until visibility is confirmed).
   - Confirm the mail source settings hold `imap_agent`, `folder`, and `from` (patterns or `"*"`) and/or `filter`.
2. **Switch on:**
   - Set `"mail_manage_subscription": true` in `#memex`'s runner config and reload `#memex`.
   - Check `mmx status` and `#memex` logs: verify the mail source shows no `subscription_error` and its
     `subscription` setting holds the reused or newly created subscription id.
3. **How to undo:**
   - Set `"mail_manage_subscription": false` in `#memex`'s runner config and reload `#memex` (memex stops
     touching subscriptions, clears any stored `subscription_error`, and leaves existing subscriptions intact).
   - If memex created a new subscription you want to remove, delete it explicitly:
     `agent-bus call '#imap/<account>' 'sub delete <id>'`.

## 5. Backups and maintenance

`#memex` makes a daily backup into `backups/` inside its work directory (readable by its user only),
checks that it restores, and reports the check in `mmx status` (you can also run `mmx backup` or
`mmx backup check` on demand). Keep backups out of Git and synced folders.

Before upgrading to a newer checkout, test the schema migration offline against a backup file in memory
with `bun run test:upgrade <backup file>`: it prints the version change, elapsed time, new tables, and
exits non-zero if the upgrade fails or changes any existing table's row count (never touching the live database).

If fetched web pages were stored with broken or empty text, inspect and re-fetch them with:

```sh
mmx pages repair                 # count affected pages and estimate re-summarize cost
mmx pages repair go              # re-fetch affected pages
mmx pages repair go --item <id>  # re-fetch one page by id
```
