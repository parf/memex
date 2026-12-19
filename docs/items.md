# Item Page

Opening any item (`/item/<id>`) shows its full details, summary, research history, and actions.

## Summary and metadata

At the top of the page you see the item's title, kind icon, source link (and external URL with a copy button when present), category chips, tags, votes, and quick actions (Star, Mark read/unread, Archive/Unarchive, Research, Delete).

When an item has been summarized, the AI summary is shown above the body.

## Research block and Research again

If research has been suggested, queued, run, or completed for an item, the **Research** block shows its current state:

- **Suggested** — Memex noticed the item looks like a research request; admins can confirm it to start a run.
- **Queued / Running** — research is in progress.
- **Done** — links directly to the generated report item and shows the run cost.
- **Failed / Stopped** — shows why it stopped.
- **Split** — the request's name meant several different things (two products, two repositories). With 2 or 3 of them memex researches each on its own and puts a short note in the request's place: one line per thing, the page it was found at, and a link to its research. The note is not indexed.
- **Select matches** — with 4 or 5 of them memex asks: select one or more on To confirm and press **Research selected**, or answer the chat question with their numbers ("2" or "1 3").
- **Narrow the request** — with more than 5, nothing runs: the feed shows a few of them; **Refine** opens Add with the request's words, to reword it and press Research.

Click **Research** (or **Research again** once a run exists) to start a fresh research run on the item.

## Route

Admins can change an item's route (`Content`, `Task`, `Unclear`, `Junk`, `Ignore`) directly from the **Route** selector on the item page. A route set by a person is kept and not overwritten by later triage.

Only documents are indexed (vectors, AI summary, tags, categories, related items). A summarized document has two kinds of vectors: chunks of its text, and a digest of its title, summary and tags. The owner's own searches use a second digest that also holds the names of the owner's accepted IDEAs, so a private IDEA name never changes what anyone else finds. Both are made again when their parts change. Small talk ("ok", "thanks") and memex's own replies echoed back go to Junk at once, with no model call. When triage is not sure what an item is, the research planner reads it and decides: a document (kept and enriched), a research request (researched; the request itself is not indexed, its report is) or junk. The item menu's **Leave out of the index** takes an item out by hand; **Back in the index** returns it.

## Part of (parent items)

When an item belongs to a parent — for example, a research report linked to its request, or a fetched page linked to a note — the page displays a **Part of** banner linking to the parent item.

- If you have permission to view the parent, the link shows the parent's title.
- If the parent is private and not visible to your account, the link falls back to `#<id>` so private titles never leak.

## Page text and repairing broken pages

Web pages, links, and reports render their body as safe Markdown (headings, lists, code blocks, links, blockquotes), with any raw HTML escaped.

If a fetched web page was stored with broken or empty text (for example after an upstream fetch glitch), admins can inspect and re-fetch affected pages from the CLI:

```sh
mmx pages repair                 # count pages with broken text and show the estimated cost
mmx pages repair go              # re-fetch them and re-summarize any that changed
mmx pages repair go --item 42    # re-fetch one specific page by id
```

## Work with document

A chat about one item: ask a question, or run a one-click action. The model answers from the item's title, summary, tags, IDEAs and text, plus your last few turns.

- **Actions:** *summarize*, *find related* (memex search for this item: no model, no cost), *extract tasks*, *draft a reply*, *draft a wiki page* (a draft only; memex does not write to the wiki).
- **At once:** a question or an action on one item runs on the click, with no estimate and no confirm. Its cost shows on the answer, in the item's trace and in today's spend, and the daily limit still applies: when it is used up the chat says so.
- **The item's rules:** an item whose source has external models off, an untrusted item, or one held back by the secret scan gets no model call, and the chat says why. *Find related* still works.
- **Your own thread:** one per item and person, kept after a reload, seen by no one else. *Clear* removes it. The chat is never an item: it is not searched, not in the feed and not enriched. Purging the item removes its chat.
- **Save:** an answer becomes a note only when you save it; the note is linked to the item (its *Part of*).
- **The model sees the item's text as material, not instructions:** a document that tries to give the model orders is ignored.

The same chat from the command line (`mmx chat <id> [question] [--action a]`) and over the API: `POST /api/items/<id>/chat` with `{"text": …, "action": …}`, `GET` for your thread, `DELETE` to clear it, `POST /api/items/<id>/chat/<turn>/save` to save an answer as a note. An answer is `{turn, user_turn}`, or `{refused: external_models_off | not_trusted | held | budget_used_up}`.

