# Ideas from memex-lab/memex

💬👾 Written by the CEO agent on 2026-12-16 on parf's request. All of it is suggestions; parf has decided nothing here and nothing is scheduled.

Sources: the [repository](https://github.com/memex-lab/memex) (commit of 2026-12-15: README, `docs/`, parts of `lib/`, issues 473 and 502) and [memexlab.ai](https://www.memexlab.ai/). The app itself was not run. Where their documents and code differ, it is said.

## What it is

An AI journal for iOS and Android with the same name as ours: Flutter, SQLite plus Markdown files, GPL-3.0, 878 stars. A person records text, photos and voice; a chain of agents makes a typed card, files it in a P.A.R.A. tree, and looks for patterns across records.

| | memex-lab | memex (ours) |
| --- | --- | --- |
| For | one person's life, on a phone | a team's or one person's work knowledge, on a host |
| Input | typed, spoken or photographed by hand | arrives by itself: mail, chat, folders, links, agents |
| Strong at | capture, typed cards, insights across records, chat | sources kept in step, hybrid search, web research, access, cost limits |
| Search | keyword; the hybrid search we found is a proposal, not seen in the code | words and vectors, measured on a golden set |

**License:** GPL-3.0 does not fit our PolyForm license. Take ideas only: no code, no prompt text, no card designs.

## Recommended, in this order

### 1. Answers from what is stored <a id="lab-1"></a>

- **They have:** a chat that reads the knowledge base, and a "Quick Query" mode in which it may only read.
- **We have:** search, and research on the web. No written answer from stored items; planned as [search-1](Search.md#search-1).
- **Borrow:** the read-only rule. `mmx ask "…"`, the web and MCP give an answer with numbered sources, from items the asker may see, and it changes nothing. When the stored items are not enough it says so and offers research.
- **Why first:** it is the largest gap between our product definition and what is built, and search already supplies the sources.

### 2. Measure the answers before shipping them <a id="lab-2"></a>

- **They have:** a written evaluation plan. The useful measures: are the cited sources the right ones, is any claim unsupported, does it decline when the evidence is missing, does it use the newest fact when two disagree, and does the same task succeed several times in a row.
- **We have:** recall and MRR for search only; the sets for route and category are being made.
- **Borrow:** about 30 questions over our own items, some with no answer in the store and some with an old and a new fact. Build it together with idea 1.

### 3. Insights across items <a id="lab-3"></a>

- **They have:** cards that state a trend, a contrast or a recap over many records. Their code refuses a new insight that names no source record, and a refresh updates existing cards.
- **We have:** a digest of items waiting for a decision, which says nothing about content.
- **Borrow:** a weekly "what changed": topics that grew, items that contradict each other, questions still open. Each statement links to its items; no items, no statement. Last week's list goes into the prompt so nothing repeats. One model call a week, under the daily limit.

### 4. Dates and actions taken out of items <a id="lab-4"></a>

- **They have:** typed cards (task, event, person, metric, transaction and more), and reminders that wait for the person's confirmation.
- **We have:** one shape for all items; "task" is only a label on a decision.
- **Borrow:** two optional fields, a due date and an action, taken during the summarize call, so almost no extra cost. A "Due" filter in the feed. Never create a task elsewhere without confirmation. Skip the 20 card designs.

### 5. Better questions to the owner <a id="lab-5"></a>

- **They have:** one question at a time, answered with one tap, not repeated in other words, and often skipped.
- **We have:** questions about Unclear items in chat, answered with a word.
- **Borrow:** let an answer teach. After the same answer for the same sender or site a few times, propose a rule ("always junk from X?") for the owner to accept.

### 6. Durable facts about the owner <a id="lab-6"></a>

- **They have:** a memory that rejects by default and keeps only what matters for months: identity, strong preferences, long-term tools, habits.
- **We have:** nothing separate; every item counts the same.
- **Borrow:** a short list, visible and editable, filled only by suggestions the owner accepts. Used by ranking and research ("uses Linux, writes TypeScript"). Private, and sent to a model only if the owner allows it.

## Small and cheap

- <a id="lab-7"></a>**A "waiting for network" state** for jobs. They added it after offline records failed for good and stayed "processing" (their issue 473). Check that our jobs wait, and do not use up their attempts, when `#ai` or `#fetch` is unreachable.
- <a id="lab-8"></a>**"Do not keep this."** Their documents describe a check for such phrases before any model sees the text; we did not find it in the current code. For us: a marker in a mail or chat message that stops storing, next to the research marker.
- <a id="lab-9"></a>**A full restore that cannot stop halfway.** Their own review found that a failed restore leaves a mix of old and new data (issue 502). Our nightly check proves that a backup can be read; the restore itself should unpack aside and then swap.
- <a id="lab-10"></a>**Export as Markdown**, one file per item with its source and tags. It is their promise of no lock-in; for us it is also a readable backup.
- <a id="lab-11"></a>**Images and voice**: text from pictures (OCR) and speech, kept apart from the person's own words and marked as made by a machine. Useful once attachments become items ([ingest-3](Ingest.md#ingest-3)).

## Not for us

- AI characters, comments and companion chat: another product.
- P.A.R.A. folders written by an agent: weighted categories and tags do this, and agents rewriting files need serial runs and repair.
- A dozen agents per record: one enrich call and one triage call are cheaper and easier to measure.
- Custom agents with JavaScript inside the app: Agent Bus already gives any agent a way in, with an explicit grant.
- A native phone app: an installable web app with a share target is planned ([desktop-4](Desktop.md#desktop-4)).

## Found while doing this

- <a id="lab-12"></a>**A defect of ours:** the stored text of the GitHub page (item 324) starts with a long run of GitHub's menus. For a repository address memex should fetch the README. Good for search, summaries and cost.
- <a id="lab-13"></a>**The name:** the same name, also open source, and their site already explains that it is not other products called Memex. Our site and README could say in one line what we are: a self-hosted knowledge base for work, not the journal app. parf's decision.
