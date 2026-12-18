# Feed & Search

The Feed (`/`) is your main reading and search screen.

## Cards and List views

Use the view switch in the top filter bar (or press `v`) to switch between:

- **Cards** (default) — shows each item's title, kind icon, source link, summary, category chips, tags, and hover/focus action buttons.
- **List** — a compact, dense list showing rank, upvote button, title, domain, points, source, category, tags, and quick actions without summaries.

Your choice is remembered in this browser.

## Order: New, Relevant, Important

- **New** (default when browsing without a search query) — newest items first.
- **Relevant** (available and default when searching) — combines keyword match and semantic (vector) similarity with votes (with keyword weights set, the keyword match knows word forms, "кошки" finds "кошка", and counts a hit in the title or summary above one in the body); untrusted items, near copies and ignored items rank lower. Neither an item's age nor its kind lifts it here.
- **Important** — ranks items by a time-decayed score: `(points - downvotes) / (age_hours + 2)^1.8`, where `points` starts at `1` plus upvotes (a star counts as an upvote if you have not voted). Newer items with upvotes rise to the top and age down naturally.

In every order, items with more downvotes than upvotes are **demoted** to the bottom of the results (still findable, never silently hidden).

## Time switch

The time switch (`1W`, `2W`, `1M`, and `…` for `2M`, `3M`, `6M`, `9M`, `1Y`, `All`) limits the feed to items from that period.

- Default on the web is **`2W`** (last 2 weeks).
- Your selection is remembered in this browser.
- Press `t` to cycle through time scopes.
- If a period has no items, the empty state offers one-click links to widen the window.

## Left-panel filters

The left panel narrows the feed by:

- **Category** (including **Uncategorized**)
- **Top tags** and **New tags** (with **All tags →** linking to `/tags`)
- **Top ideas** and **New ideas**, once you have ideas (with **All ideas →** linking to `/ideas`); see [Ideas](ideas.md#ideas-in-the-feed)
- **Source** — shows a colored status dot next to any source that is paused, disabled, or reporting an error (hover for details)
- **Kind** (`Note`, `Web page`, `Email`, `Message`, `File`, `Report`)
- **Route** (`Content`, `Task`, `Unclear`, `Junk`, `Ignore`)

Each section can be collapsed or expanded, and your open/closed sections are remembered in this browser. On wide screens, click the collapse button in the top-right corner of the panel (or press `Ctrl+B` / `Cmd+B` / `\`) to hide the panel and use the slim expand handle on the left edge to bring it back. On smaller screens, open **Filters** from the navigation menu.

## Starred, Archived, and Clear

- **Starred** (star icon) — shows only starred items.
- **Archived** (archive icon, admins only) — includes archived items in the feed. On narrow screens, both toggles live in the `⋯` menu with text labels.
- **Clear** — appears only when a real filter or search query is active (category, tag, idea, source, kind, route, unread, starred, archived, or search text). Changing time scope, order, or view does not trigger `Clear`, and clicking `Clear` keeps your current time scope, order, and view. After an idea filter, `Clear` returns to your usual period, because clicking an idea had opened the Feed at that idea's period.

## Read and unread items

- **Unread** item titles appear in bold blue.
- **Read** item titles appear in the regular muted body colour.
- Use **All / Unread** in the top bar to focus on unread items, press `r` on a card or item page to toggle read state, or click **Mark page read** to clear the current page.
