# CLI Reference

The `mmx` command (`memex` stays a working alias) talks to your core (`MEMEX_CORE`, default `#memex`). Run `mmx help` (or `mmx` with no arguments) at any time to print the built-in summary, and add `--json` to any command for raw JSON output.

## Short forms (CLI only)

- `mmx "<topic>"` — research a topic (any first argument containing whitespace starts research, even if it begins with a command word; flags after it work).
- `mmx <http(s) url>` — research a web page (quote URLs containing `?` or `&` so your shell does not interpret them; `mmx link <url>` still saves a page without research).
- `mmx r <id|url|topic> [--how <text>]` — short form for `mmx research`.
- `mmx s <words> [--kind k] [--source s] [--limit n]` — short form for `mmx search`.
- An unknown command prints an error with a hint (`mmx r <word>` for a single word, or the quoted form `mmx "<topic>"` for several words) and never starts paid research.

## Adding & research

- `mmx add <text> [--research]` — keep a note (with `--research` to start research immediately).
- `mmx link <url> [--note <text>] [--research]` — save a web page with an optional note (no research unless `--research`).
- `mmx research <id|url|topic>` — start research on an existing item, a URL, or a topic.
- `mmx capture [--research]` — add the current clipboard (a link if it is a URL, otherwise a note); designed to bind to a desktop keyboard shortcut.

## Reading & searching

- `mmx search <words> [--kind k] [--source s] [--limit n]` (or `mmx s …`) — hybrid keyword + semantic search. When search falls back to keywords only, prints one line `words only: <reason>` (with `--json`, keeps the JSON array on stdout and prints the `words only:` line on stderr). Bus JSON callers can opt in with `{"op":"search","q":"…","with_reason":true}` to receive `{hits, words_only?}`.
- `mmx recent [n]` — newest items.
- `mmx important [n]` — items ranked by the Important score.
- `mmx show <id>` — show an item's details and summary.
- `mmx original <id>` — print the stored original text/payload.
- `mmx related <id>` — items linked in either direction.
- `mmx similar <id>` — semantically similar items.
- `mmx chat <id> [question]` — ask the model about one item (the answer uses its text); `--action summarize|related|tasks|reply|wiki` runs a one-click action; bare `mmx chat <id>` prints your thread. See [Work with document](items.md#work-with-document).
- `mmx runs <id>` — research runs for an item.
- `mmx research list` (or `ls`, `runs`, `status`) — open and recent research requests; `mmx list` — recently saved items. To research such a word itself, quote it: `mmx research '"list"'`.
- `mmx confirm item <id> dismiss` — drop a research suggestion (or a failed run) you do not want: no research runs and the item stays. The feed's Dismiss does the same.
- `mmx research mixed` — admin: list research reports whose text says the subject is ambiguous (found by phrase, shown with it). It only lists: to split one, run Research again for each subject; to drop it, archive it.
- `mmx trace <id>` — job and usage history for an item.

## Curating items

- `mmx mark <id> read|unread|star|unstar` — update read or starred state.
- `mmx vote <id> up|down|none` — thumbs up, thumbs down, or clear vote.
- `mmx route <id> <route>` — set route (`content`, `task`, `unclear`, `junk`, `ignore`).
- `mmx archive <id>` / `mmx unarchive <id>` — archive or restore an item.
- `mmx purge <id>` — permanently delete an item.
- `mmx junk` / `mmx unclear` / `mmx proposals` — view the Junk, Unclear, or Proposals folders.
- `mmx noindex <id>` / `mmx index <id>` — leave an item out of search, the feed and AI enrichment (its vectors are deleted at once), or bring it back (its enrichment is queued at once, within the daily limit). The item's owner or an admin; a request you typed cannot be indexed (its report is the document); one the research planner decided turns back into a document, and its run stops if it has not started.
- `mmx admin reindex [--yes]` — count the items whose keyword index was built with other languages than `search_languages` (or not yet); `--yes` builds it again for every item (free, no model call; a few seconds for a few hundred items). The core also does this by itself at start, a small batch at a time.
- `mmx admin digest-backfill [--yes]` — once, for an existing base: count the summarized items that lack their digest vectors (every viewer's and the owner's) and the cost (one short embedding each, one for both when the item has no IDEA); `--yes` queues them.
- `mmx admin noindex-pass [--dry-run|--yes]` — once, for an existing base: flag stored research requests and Junk out of the index and drop their vectors and AI summaries, tags and categories (people's own picks stay); old Unclear items lose their vectors and go to the research planner (about $0.002 each). Without `--yes` it only prints the counts and the cost.
- `mmx idea "<name>" [--item <id>] [--quote <text>] [--meaning <text>]` — add an IDEA by hand (final at once; matches existing documents for review in Suggested documents).
- `mmx ideas [--since <period>] [--sort count|name|newest] [--archived] [--limit n]` — list your IDEAs with item counts and added dates (`--since` accepts `1w`..`5y` and `all`).
- `mmx ideas suggest [go <run> | status [<run>] | stop <run>]` — count and estimate an automatic IDEA suggestion run, start it with `go <run>`, check progress with `status`, or stop it with `stop <run>`.

## Categories & maintenance

- `mmx categories recategorize [all|uncategorized|low] [--source s|--category c|--filter '<feed query>' --limit N]` — re-categorize eligible items under the `"up to $x"` ceiling rule.
- `mmx categories status [run]` — check progress of a re-categorize run.
- `mmx categories stop <run>` — stop an active re-categorize run.
- `mmx categories rename <from>[,<from>…] <to>` — rename or merge categories (person picks are kept).
- `mmx categories describe <id> <text>` — set a category's description (trimmed, up to 200 characters).
- `mmx categories suggest [expand] [go] [--filter '<feed query>' --limit N]` — estimate or generate new category proposals (or splits with `expand`).
- `mmx categories proposals` / `accept <id> [name]` / `reject <id>` / `apply` — inspect and apply category proposals.
- `mmx resummarize --stale [--source s] [--limit n]` / `resummarize --sample <n> [--source s]` — re-summarize stale items or preview a sample.
- `mmx admin enrich-missing [--source s] [--yes]` — count eligible items missing a summary or body vectors (by source and skip reason, with estimated cost); pass `--yes` to queue enrich jobs through the normal queue and budget.
- `mmx pages repair [go] [--item <id>]` — count or re-fetch pages stored with broken text.
- `mmx golden items <file> [--go]` — score a set of made-up items: the route and category the model gives each, against the expected ones. Without `--go` it shows the number of model calls and the cost ceiling; with `--go` it runs in the background within the daily limit and records the result. The set is `{"name", "items": [{id, kind, title, text, route, category}]}`; kind is the stored kind (note, mail, page, message), a link is a page with `"link": true` scored for category only, and a route or category may be a list of accepted answers. The repository's set is `golden/items.json`.
- `mmx golden search <file> [--go]` — score a set of search queries (`[{"q": …, "expect": [source keys]}]`): recall@10 and MRR, pass or fail against the agreed thresholds. Only the set's name and a hash are kept; a miss is shown by its position in the file. Add `--digest-weights 0,1,1.2,1.5` to score the set at several digest weights in one run (each query embedded once); the table shows recall@10 and MRR per weight, as you (the owner) and as another viewer. Add `--kw-weights 0,1:0.4:0.1,1:1:0.1` to try keyword weights too (each `a:b:d` weights the title, the summary and tags, and the body; `0` is the keyword search without word forms); with both flags every pair is scored. After `a:b:d` an entry may name `/or=x` (the OR fallback, `search_keyword_or`), `/rrf=x` (the keyword list's share in the merge, `search_keyword_rrf`) and `/ab` (only title and summary hits count, `search_keyword_ab`), `/strict` (the OR fallback only when nothing has every word), `/orvec=x` (the OR fallback only when the vector's best is farther than x, `search_keyword_or_vec_min`), `/orcap=x` (no OR hit above the vector's best when it is at most x away, `search_keyword_or_vec_cap`), `/exact` and `/tail=x` (exact-word hits first in their old order, the rest at share x), `/tie` (ties to the item in both lists, then the vector's), e.g. `1:0.4:0.1/exact/tail=0.1/or=0.25/strict/tie`. `--explain 1:0.4:0.1` (instead of a sweep) runs each query at the configured weights and at that one, and prints per query the expected item's rank in each, the keyword hit counts and, where it moved, each half's rank and RRF share for it and for every item now above it (item ids only; nothing is recorded).
- `mmx golden history [items|search]` — the recorded golden runs with their scores, model, instruction version and cost.

## Sources & confirmations

- `mmx sources` — list configured sources.
- `mmx source add <name> <connector> --external-models yes|no --accepts-research yes|no [--title <text>] [--settings '<json>'] [--visibility private|public]` — add a source.
- `mmx source test <name> [<connector>] [--settings '<json>']` — test a source configuration.
- `mmx source pause|resume|sync|reset <name>` — control a source.
- `mmx source set <name> [--title <text>] [--external-models ..] [--settings ..] [--category a[,b]] [--description <text>] [--category-mode fixed|add] [--category-rule prefix=a,b] [--yes]` — update source settings, including source categories and folder prefix rules (`--description` sets the description of a newly created single category).
- `mmx suggestions` — list pending research suggestions.
- `mmx confirm estimate <id> yes|no` — approve or decline a waiting cost estimate.
- `mmx confirm job <id> retry|drop` — retry or drop a parked job.
- `mmx confirm item <id> release|purge` — release or purge a held item.
- `mmx confirm suggestion <id>` — start a suggested research run.

## Admin, budget & tokens

- `mmx status` — core health, queue counts, last backup, and daily spend.
- `mmx usage` — model call usage and costs.
- `mmx limit <usd>` — set the daily paid-call limit in USD (default 10; on the web: Settings → Daily limit). At the limit, paid AI and data requests pause for the day, and a refusal says what was spent, what the request would cost and the limit; raising the limit lets waiting work go at once.
- `mmx backup [check]` — run a backup or verify the latest backup restores cleanly.
- `mmx audit` — recent admin audit log.
- `mmx principals` — list principals and roles.
- `mmx token issue <name> <role> [--label <text>]` — issue a token (shown once).
- `mmx token revoke <id>` — revoke a token by id.
- `mmx scope <name> private|no-private|research|no-research` — grant or revoke private visibility or research permission.
