# Ideas from the LLM wiki pattern

💬👾 Written by the CEO agent on 2026-12-16 on parf's request. All of it is suggestions; parf has decided nothing here and nothing is scheduled. Companion to [ideas-memex-lab.md](ideas-memex-lab.md).

Sources, read on 2026-12-16: OpenKnowledge's [LLM wiki guide](https://openknowledge.ai/docs/workflows/karpathy-llm-wiki) and its pages on search, agent memory, entity vaults, meetings and broken links; Andrej Karpathy's [original note](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f). The app was not run. OpenKnowledge is GPL-3.0: ideas only, no code or text.

## The pattern

- **Three layers:** raw sources that never change; wiki pages that an agent writes and keeps current; a rules file that tells the agent how.
- **Three operations:** *ingest* (one source may update 10 to 15 pages), *query* (answer with citations, and **file good answers back as pages**), *lint* (find contradictions, outdated claims, orphan pages, gaps).
- **The argument:** plain retrieval works everything out again for each question. A wiki works it out once and keeps it current, so knowledge adds up.

## What it means for us

The owner's wiki already follows this pattern. memex is the layer below it: it collects raw sources by itself and finds things in them. What is missing is the step between them, and the adding up.

| Part of the pattern | memex today |
| --- | --- |
| Raw sources, kept unchanged | yes: the original is kept with each item, and arrives by itself |
| Search with evidence | yes: words and vectors |
| Pages that stay current | no: each research run makes a new report |
| Good answers kept | research reports only; there are no written answers yet |
| Health check | no |
| Feeding the wiki | no: planned as [research-1](Research.md#research-1) to [research-5](Research.md#research-5) |

## Recommended, in this order

### 1. Ask sites for Markdown <a id="wiki-1"></a>

Many documentation sites return clean Markdown when the request says `Accept: text/markdown`. Tested on 2026-12-16: openknowledge.ai and code.claude.com do, GitHub does not. memex stored the OpenKnowledge page (item 327) with the site's menus at the top. Ask for Markdown first and fall back to HTML; for GitHub repositories take the README ([lab-12](ideas-memex-lab.md#lab-12)). Better summaries, vectors and search for less money. First check whether `#fetch` can send that header.

### 2. One page per subject, updated by later research <a id="wiki-2"></a>

A second research run on a subject updates its page instead of adding another report. This is the option already kept open in [research-7](Research.md#research-7). Use the two zones of the entity vault:

- **Current view:** rewritten when the evidence changes.
- **Timeline:** dated lines, each with its item, only ever added to.

The timeline makes a wrong rewrite visible and repairable. A person's edit is never overwritten, as with categories.

### 3. Keep good answers <a id="wiki-3"></a>

When written answers exist ([lab-1](ideas-memex-lab.md#lab-1)), give each a "Keep" button, or `--keep` on the command line. The answer becomes an item with links to its sources. Two rules: it is marked as made by AI, and a later answer must cite the original sources, never a kept answer alone. Otherwise one mistake feeds the next.

### 4. Hand items to the wiki <a id="wiki-4"></a>

Let the wiki session ask memex for what is new and worth a page, then report back which page it wrote. memex offers; the wiki agent decides and writes. Start with starred items and research reports only, so the wiki does not fill with mail. This needs parf's answers to the open questions №Q14, №Q15 and №Q16 ([research-2](Research.md#research-2) to [research-4](Research.md#research-4)).

### 5. A monthly health check <a id="wiki-5"></a>

A report that changes nothing by itself:

- **Free, from the database:** links that no longer work, near copies, items with no category or no related item, reports older than their sources.
- **Paid, with an estimate first:** items on one subject that contradict each other, and subjects mentioned often that have no report yet. The second list becomes research suggestions.

This belongs with the weekly "what changed" ([lab-3](ideas-memex-lab.md#lab-3)): one page, two parts.

## Small and cheap

- <a id="wiki-6"></a>**More context in one read.** Their page read also returns how many pages link to it and which. `mmx_get` gives related items already; add when the page was fetched, whether a newer copy exists, and which reports cite it. An agent then needs fewer calls.
- <a id="wiki-7"></a>**A standing line for agents.** A ready text for `AGENTS.md` or `CLAUDE.md`: "Search memex before answering about our work, and save decisions there." Without it agents forget the tool exists. Goes into the MCP setup guide.
- <a id="wiki-8"></a>**Meeting transcripts as a source,** keyed by recorder and meeting ID so a second import updates instead of duplicating, with the transcript kept word for word.

## Not for us

- **Search without vectors.** They let the agent search in several steps over files. That suits a few hundred curated pages; our input is larger and not curated. An agent can already search memex in several steps through MCP.
- **An editor and a desktop app.** The wiki and its tools do this.
- **memex writing the wiki directly.** Two writers on the same files need merging and repair. One agent owns the wiki; memex supplies it.

## The two lists together

1. Clean page text ([wiki-1](#wiki-1), [lab-12](ideas-memex-lab.md#lab-12)): small, and everything after it gains.
2. Written answers with sources, and their measurement ([lab-1](ideas-memex-lab.md#lab-1), [lab-2](ideas-memex-lab.md#lab-2)).
3. Keep good answers ([wiki-3](#wiki-3)).
4. One page per subject ([wiki-2](#wiki-2)).
5. Weekly "what changed" with the monthly check ([lab-3](ideas-memex-lab.md#lab-3), [wiki-5](#wiki-5)).
6. The hand-off to the wiki ([wiki-4](#wiki-4)), after parf's answers.
