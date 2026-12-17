# CLI Reference

The `memex` command talks to your core (`MEMEX_CORE`, default `#memex`). Run `memex help` at any time to print the built-in summary, and add `--json` to any command for raw JSON output.

## Adding & research

- `memex add <text> [--research]` — keep a note (with `--research` to start research immediately).
- `memex link <url> [--note <text>] [--research]` — save a web page with an optional note.
- `memex research <id|url|topic>` — start research on an existing item, a URL, or a topic.
- `memex capture [--research]` — add the current clipboard (a link if it is a URL, otherwise a note); designed to bind to a desktop keyboard shortcut.

## Reading & searching

- `memex search <words> [--kind k] [--source s] [--limit n]` — hybrid keyword + semantic search.
- `memex recent [n]` — newest items.
- `memex important [n]` — items ranked by the Important score.
- `memex show <id>` — show an item's details and summary.
- `memex original <id>` — print the stored original text/payload.
- `memex related <id>` — items linked in either direction.
- `memex similar <id>` — semantically similar items.
- `memex runs <id>` — research runs for an item.
- `memex trace <id>` — job and usage history for an item.

## Curating items

- `memex mark <id> read|unread|star|unstar` — update read or starred state.
- `memex vote <id> up|down|none` — thumbs up, thumbs down, or clear vote.
- `memex route <id> <route>` — set route (`content`, `task`, `unclear`, `junk`, `ignore`).
- `memex archive <id>` / `memex unarchive <id>` — archive or restore an item.
- `memex purge <id>` — permanently delete an item.
- `memex junk` / `memex unclear` / `memex proposals` — view the Junk, Unclear, or Proposals folders.

## Categories & maintenance

- `memex categories recategorize [all|uncategorized|low] [--source s|--category c|--filter '<feed query>' --limit N]` — re-categorize eligible items under the `"up to $x"` ceiling rule.
- `memex categories status [run]` — check progress of a re-categorize run.
- `memex categories stop <run>` — stop an active re-categorize run.
- `memex categories rename <from>[,<from>…] <to>` — rename or merge categories (person picks are kept).
- `memex categories suggest [expand] [go] [--filter '<feed query>' --limit N]` — estimate or generate new category proposals (or splits with `expand`).
- `memex categories proposals` / `accept <id> [name]` / `reject <id>` / `apply` — inspect and apply category proposals.
- `memex resummarize --stale [--source s] [--limit n]` / `resummarize --sample <n> [--source s]` — re-summarize stale items or preview a sample.
- `memex pages repair [go] [--item <id>]` — count or re-fetch pages stored with broken text.
- `memex golden items <file> [--go]` — score a set of made-up items: the route and category the model gives each, against the expected ones. Without `--go` it shows the number of model calls and the cost ceiling; with `--go` it runs in the background within the daily limit and records the result. The set is `{"name", "items": [{id, kind, title, text, route, category}]}`; kind is the stored kind (note, mail, page, message), a link is a page with `"link": true` scored for category only, and a route or category may be a list of accepted answers. The repository's set is `golden/items.json`.
- `memex golden search <file> [--go]` — score a set of search queries (`[{"q": …, "expect": [source keys]}]`): recall@10 and MRR, pass or fail against the agreed thresholds. Only the set's name and a hash are kept; a miss is shown by its position in the file.
- `memex golden history [items|search]` — the recorded golden runs with their scores, model, instruction version and cost.

## Sources & confirmations

- `memex sources` — list configured sources.
- `memex source add <name> <connector> --external-models yes|no --accepts-research yes|no [--title <text>] [--settings '<json>'] [--visibility private|public]` — add a source.
- `memex source test <name> [<connector>] [--settings '<json>']` — test a source configuration.
- `memex source pause|resume|sync|reset <name>` — control a source.
- `memex source set <name> [--title <text>] [--external-models ..] [--settings ..]` — update source settings.
- `memex suggestions` — list pending research suggestions.
- `memex confirm estimate <id> yes|no` — approve or decline a waiting cost estimate.
- `memex confirm job <id> retry|drop` — retry or drop a parked job.
- `memex confirm item <id> release|purge` — release or purge a held item.
- `memex confirm suggestion <id>` — start a suggested research run.

## Admin, budget & tokens

- `memex status` — core health, queue counts, last backup, and daily spend.
- `memex usage` — model call usage and costs.
- `memex limit <usd>` — set the daily paid-call limit in USD.
- `memex backup [check]` — run a backup or verify the latest backup restores cleanly.
- `memex audit` — recent admin audit log.
- `memex principals` — list principals and roles.
- `memex token issue <name> <role> [--label <text>]` — issue a token (shown once).
- `memex token revoke <id>` — revoke a token by id.
- `memex scope <name> private|no-private|research|no-research` — grant or revoke private visibility or research permission.
