# Web Pages

The page URLs of Memex Web. ✅ exists, `[ ]` remains; a URL marked *planned* does not exist yet. What each page is for: [WebFunctionality.md](WebFunctionality.md). Plan: [Web.md](Web.md), [№M25](DONE.md#M25), [№M26](DONE.md#M26). Every page needs a signed-in session, and every action carries a one-time form token ([№H33](DECISIONS.md#H33)).

## `/login` ✅

Sign in with a memex token.
- ✅ Token field; a refused token says so
- ✅ Sign out (`POST /logout`) from any page
- ✅ After sign-in, show who is signed in and with which role; `/me` shows what the session may do

## `/` and `/feed` ✅

The stream of items.
- ✅ Filters: source, category, kind, order (newest, important), read, starred, route
- ✅ Each entry: title, kind, source, date, category, summary
- ✅ Next page past 50 items
- ✅ Source and category chosen from lists; counts per source and category
- ✅ Unread and starred markers on each entry
- [x] Active filters on their own line under the top row, "Filters:" then the chips (e.g. `#open-source ×`) and one Clear; the line shows only when a filter is set. The top row keeps only its controls: star, archive, view switch, "…" (parf, 2026-12-17) Deployed 2026-12-17 (d05ae0d).
- [ ] The Filters line also shows chips for the search word, the source and the category, each with its ×, so "Filters: Clear" never stands alone (CEO, 2026-12-17, under parf's "do what's need to be done").

## `/search` ✅

One search box over everything the user may see.
- ✅ Results like the feed; `source`, `category`, `kind` in the URL
- ✅ The same filter controls as the feed

## `/item/<id>` ✅

One document.
- ✅ AI title, summary and tags; body as inert text; source, author, date, original link
- ✅ Actions: mark read or unread, star, research this, archive, open the original
- ✅ Related items
- [ ] Related items as the feed's own cards (the same renderer: title, summary, source, date, tags and IDEAs, star and vote on hover, grid or list by the feed's view switch); order and count as before, no new controls (parf, 2026-12-17)
- ✅ For a research request: its runs with state, cost and report link
- ✅ For a report: its request, mode, cost, sources and pages that failed to open
- ✅ Duplicates
- ✅ Change route or category
- ✅ Cited memex items as excerpts and picked links marked ([№D51](DECISIONS.md#D51))
- [ ] Thumbs up and down ([№M29](TODO.md#M29))

## `/item/<id>/original` ✅

The stored original, as plain text in a sandbox with no script.

## `/add` ✅

Submit a document or a research request.
- ✅ One field for a link or a text; "research this" switch
- ✅ A clear choice between document, link research and topic research
- ✅ Optional title, note and category
- [ ] File upload (no ingest operation for files yet)

## `/confirm` ✅

What waits for the owner.
- ✅ Research suggestions → Research
- ✅ Cost estimates → Go or Decline
- ✅ Parked jobs → Retry or Drop
- ✅ Items held by the secret scan → Release or Purge

## `/sources` ✅

Where documents come from.
- ✅ Table: name, connector, state, external models, research, last run, last error
- ✅ Pause or resume, sync
- ✅ Add a source with a test step and the two questions
- ✅ Edit a source's settings (`/sources/<name>`)

## `/status` ✅

Health and spending.
- ✅ Raw status data
- ✅ Readable sections: arrivals, queues, parked jobs, spending and cost per item, each source's external-models answer, last backup check
- ✅ Set the daily spending limit

## `/config/categories` ✅

The predefined categories.
- ✅ Show the categories and descriptions as YAML
- ✅ Edit and save, with validation and a preview of affected items
- ✅ Stored as a setting, with the code list as the default; triage reads the stored list

## `/users` ✅

Principals and their tokens.
- ✅ List: name, role, scope (sees private, may research), tokens
- ✅ Issue a token (shown once), revoke a token
- ✅ Change scope
- ✅ Audit log (`/users/audit`, paged)

## `/groups` *planned*

Groups of principals and what is shared with them.
- [ ] Create a group, add and remove members
- [ ] Share an item or a source with a group
- [ ] Not built in any layer yet: needs the data model first. Planned in [№M28](TODO.md#M28), after №M11, not in №M26

## `/feed.xml` ✅

Private RSS for a reader with a feed token in a header. Not a page.
