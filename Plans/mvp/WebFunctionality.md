# Web Functionality

What Memex Web supports, checked against the current web code ([`src/web/ui.ts`](../../src/web/ui.ts)). ✅ exists, `[ ]` remains. Pages: [WebPages.md](WebPages.md). Plan: [Web.md](Web.md), [№M25](DONE.md#M25), [№M26](TODO.md#M26).

## Browse Documents

- Feed
  - ✅ Newest items first, or by importance
  - ✅ Filter by source, category, kind, read, starred and route
  - ✅ Each entry shows the title, kind, source, date, category and summary
  - [ ] Paging past the first 50 items
  - [ ] Pick source and category from a list instead of typing them
  - [ ] Counts per source and per category
- Search
  - ✅ One box, with results as in the feed
  - ✅ The URL accepts source, category and kind filters
  - [ ] Filter controls on the search page itself
- Reading a document
  - ✅ The AI title, summary and tags, then the body as inert text
  - ✅ Where it came from: source, author, date and the original link
  - ✅ The stored original, opened as plain text in a sandbox
  - ✅ Mark read or unread, star or unstar, archive
  - ✅ Related items
  - [ ] Duplicates of this item
  - [ ] Change the route or the category
  - [ ] Read, unread and starred markers in lists
- Research results
  - ✅ A request lists its runs, with state, cost and a link to the report
  - ✅ A report shows its request, mode, cost, sources (memex items linked inside memex) and pages that failed to open
  - [ ] References that cite memex items shown as excerpts as well as links ([№D51](DECISIONS.md#D51))
  - [ ] The links the model picked from a page, marked as picked ([№D51](DECISIONS.md#D51))
- Syndication
  - ✅ A private RSS feed (`/feed.xml`) for a token-holding reader

## New Document Entry (ingest)

- Submit a document
  - ✅ Paste a link or a text; a link becomes a fetched page item
  - [ ] Upload a file (no ingest operation for files yet)
  - ✅ Add a title, a note or a category when submitting
- Submit a research request
  - ✅ "Research this" switch when adding a link or a text
  - ✅ "Research this" button on any item
  - ✅ A caller without the right leaves a suggestion; the owner confirms it on To confirm
  - ✅ A bare topic or question, without a link, as a clear choice on Add ([№D51](DECISIONS.md#D51))
- Sources (documents that arrive by themselves)
  - ✅ A list of sources with state, external models, research, last run and last error
  - ✅ Pause, resume and sync a source
  - ✅ Add a source with a test step, asking "external models allowed?" and "research requests accepted?"
  - ✅ Edit a source's settings after it is added (`/sources/<name>`)
- Review queue (To confirm)
  - ✅ Research suggestions, cost estimates, parked jobs, items held by the secret scan, each with its actions

## Config

- Predefined categories
  - [ ] View the categories and their descriptions
  - [ ] Edit them as YAML, validated before saving
  - [ ] Show what a change affects: items with a category that no longer exists
- Settings
  - ✅ Status as raw data: arrivals, queues, spending
  - [ ] Status as a readable page
  - [ ] Set the daily spending limit (exists in the API only)

## Users and Groups

- Users (principals and their tokens)
  - [ ] List principals with role and scope (exists in the API only)
  - [ ] Issue a token for a new client and show it once; revoke a token (API and CLI only)
  - [ ] Change a principal's scope: sees private items, may start research (API only)
  - [ ] Audit log of access changes (API only)
- Groups
  - [ ] Groups of principals, and sharing items with a group (not built; [№M28](TODO.md#M28), after №M11)
- Session
  - ✅ Sign in with a memex token, sign out
  - [ ] See who you are signed in as and what you may do
