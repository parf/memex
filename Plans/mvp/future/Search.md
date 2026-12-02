# memex FUTURE: Search

MVP page: [../Search.md](../Search.md). What FUTURE is and the rule it follows: [../FUTURE.md](../FUTURE.md). Item IDs (**search-N**) are anchors used by the coverage map ([COVERAGE.md.dist](COVERAGE.md.dist)).

Post-MVP scope for finding things: written answers, smart search, boosters, saved searches, and one search over memex items and wiki pages.

## Answers and explanations

- <a id="search-1"></a>**search-1** Answers written from the stored items, with sources ([№H15](../DECISIONS.md#H15) leaves them out of the MVP). The agreed product definition: "It answers questions from the stored knowledge and names its sources." Web ideas (agent's): "An answer on top of the results, written from the stored items, with numbered sources"; the AI panel for search ([Web.md#web-7](Web.md#web-7)). Note, not resolved: parf's original design put "AI chat support for complex questions and free-text queries" under "Maybe, but probably not" (April: "MAYBE (most likely not) support AI chats - ask complex questions/queries using text"). Source: the older plan's README.md what it is, web.md search and ask, ai-k-db.md task notes.
- <a id="search-2"></a>**search-2** "Why is this ranked here": the signals behind a result's position (web idea, agent's; listed under search in the older feature table). Source: web.md search and ask, the older plan's Subsystems.md where each feature lives.

## Saved searches

- <a id="search-3"></a>**search-3** Saved searches and collections: "Save a search as a collection or a feed" (web idea, agent's); a feed per saved search ([Syndication.md#synd-3](Syndication.md#synd-3)); collections as objects ([Core.md#core-11](Core.md#core-11)). Source: web.md search and ask, [../Search.md](../Search.md#not-in-mvp).

## Smart search and boosters (original design)

- <a id="search-4"></a>**search-4** Boosters: "Search API - query, filters, boosters"; "boosters - improve weights, apply sorting like prefer recent, or prefer specific category". The agent's gap note: "Search boosters / Smart Search (query rewrite)": "Whole layer". Source: ai-k-db.md task notes, wiki idea page ai-k-db APIs.
- <a id="search-5"></a>**search-5** Smart Search, AI-backed: "AI backed searches, not just semantic, but AI parsing and then querying ex: rewrite query text; classify it; find best filters/boosters combo"; "Search refinements suggestions based on search provide possible refinements narrow down on category". Workstream: "Weighted and smart search" (April: "Smart Search with Weights"). Source: ai-k-db.md task notes.

## Memex items and wiki pages together

- <a id="search-6"></a>**search-6** One search over memex items and `#rag` namespaces (wiki pages). Older task E.1: "`search_knowledge` over items (full text) and wiki pages (`#rag/wiki@<host>`), one ranked answer with citations"; acceptance "a query that matches one item and one page returns both, each with a path or id that opens". Older task E.2: "`similar` for an item or a page"; acceptance "for a page, the same neighbours as `#rag/wiki` `similar`". The older MCP draft had `get_page` and `cite` ("path + content hash for a hit"). The MVP searches memex items only (the wiki tree is ingested as items). Source: the older plan's TODO.md E, the older plan's README.md MCP server, [../Search.md](../Search.md#not-in-mvp).
- <a id="search-7"></a>**search-7** ❓ №Q29 What is "knowledge" for retrieval? Choices: wiki pages 🌟; inbox items already ingested 🌟; inbox items not yet ingested; skipped / untrusted items. Source: components.md №Q29.
- <a id="search-8"></a>**search-8** №Q28 residue (answered by the embedding pipeline; where vectors live is [№Q89](../QUESTIONS.md#Q89)): "yes, into `#rag/wiki` under a second table (`items`), only for items that passed the trust check" ⭐; "yes, for everything". Source: components.md №Q28.
- <a id="search-9"></a>**search-9** Open question and path from the original design page: "MVP boundary: build memex as a layer *on top of* `#rag` (and the wiki), or as a separate service?"; the agent's takeaway (2026-11-17): "A plausible MVP would be: wiki pages → `#rag` upsert (namespace `wiki`), with front matter mapped to `key1`/`key2`/labels, then a thin ranking/booster layer on top of `#rag` search." Gap row of the same page for channels: "Sync jobs that push into `#rag`". The current MVP builds memex as its own service. Source: wiki idea page ai-k-db open questions, wiki idea page ai-k-db coverage table.

## Filters and defaults

- <a id="search-10"></a>**search-10** Default queries return active items only: "default queries should return active items only"; "archived records are excluded from search by default"; spam level 3 excluded ([Core.md#core-3](Core.md#core-3)). Filters beyond the MVP set: author, tag, visibility (web idea: "filters by type, source, author, date, tag, visibility"). Source: ai-k-db.md task notes, web.md search and ask.
