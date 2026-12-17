# Ideas from GBrain

💬👾 Written by the CEO agent on 2026-12-16 on parf's request. The ideas are suggestions and nothing is scheduled; parf's own words are quoted. Companions: [ideas-llm-wiki.md](ideas-llm-wiki.md), [ideas-memex-lab.md](ideas-memex-lab.md).

Sources: [garrytan/gbrain](https://github.com/garrytan/gbrain) at `fbcf0755` (README and about fifteen of its documents; little of the code), and OpenKnowledge's [entity vault guide](https://openknowledge.ai/docs/workflows/entity-vault). It was not run. The measurements are GBrain's own.

## Where memex comes from

parf, 2026-12-16: "this was my co-inspiration. i got memex idea long time ago way before i read gbran/llm wiki".

The dated record agrees: parf's design task "AI Knowledge DataBase - AI-K-DB" was created on 2026-03-09. GBrain's repository was created on 2026-04-05, and Karpathy's LLM wiki note is from April 2026. More on the origin: [gen-2](../FUTURE.md#gen-2), [gen-9](../FUTURE.md#gen-9).

## What GBrain is

Memory for AI agents over Markdown files, by Garry Tan. 34,445 stars. It is the closest design to ours, down to the parts: TypeScript, Bun, PGLite, words and vectors merged by rank, MCP and a command line.

| | GBrain | memex |
| --- | --- | --- |
| Main unit | a page about a subject, written by an agent | an item that arrived from a source |
| Truth | Markdown files; the database is an index | the database; originals kept |
| Strong at | subjects, links between them, history, answers | intake by itself, access per item, web research, cost control |
| Size | very large, many releases a week | small |

**License:** MIT. Unlike the other two projects, code may be reused if its copyright notice is kept. Its size makes ideas more useful than code.

## 1. Timeline <a id="gb-1"></a>

parf, 2026-12-16: "idea we do not have - timeline".

### The idea

A page about a subject has two parts with opposite rules:

- **Compiled truth:** what we believe now. Rewritten when the evidence changes.
- **Timeline:** what happened, dated, each line with its source. Only added to; a mistake is corrected by a new line.

Every claim in the first part must trace to lines in the second. The example, in the shape GBrain can read:

```markdown
---
type: person
title: Jane Founder
created: 2026-05-12
author: mike
tags: [person, founder]
---

## Compiled truth

Co-founder and CEO of [[companies/jane-co|Jane Co]]. Strong on cost-per-token economics;
go-to-market is still developing.

--- timeline ---

## Timeline

- **2026-05-12** | [[meetings/2026-05-12-jane-founder-coffee|coffee meeting]] | @mike — Jane described the observability wedge. Confidence: direct note.
- **2026-05-13** | agent enrichment | @agent — Public GitHub profile confirms prior profiler work. Confidence: external profile.
```

### What is good in it

- **One line answers four questions:** when, from where, who says so, how sure.
- **The current view may be wrong without harm.** It can always be rebuilt from the timeline.
- **It shows change.** Search finds both "the launch is in September" and "the launch is in October"; only dates tell which one holds.

### What we must change

| In the format | Problem for memex | For us |
| --- | --- | --- |
| One date | a mail read today may tell of last month | two dates: when it happened, when memex learned it. If the first is unknown, say so; never guess |
| The source is free text or a link | it can break | the item's ID and a short quote |
| Confidence is free text | it cannot be filtered | a fixed list: own words, source says, model concluded |
| Never removed | a purged item must really go | a purge removes its lines and marks the current view as out of date |
| One page for all readers | **a summary can leak a private item** | each line is visible only to those who may see its item, and a shared view is built only from items all its readers may see |
| A file holds it | several writers lose changes | rows in the database; Markdown is an export |

### What memex has to build on

Originals, dates, job history and an audit exist. Nothing joins them by subject. For the subjects parf's own design already has the key: entity IDs such as `email:<address>` ([core-4](Core.md#core-4)).

### In steps, each useful alone

1. **Timeline of an item.** On the item page: arrived, changed at the source, summarized, researched, decided by a person. From data we have; no model call.
2. **Timeline of a subject.** The summarize call also returns at most three dated events and the subjects they concern. Start with people, companies, products and projects. Two subjects are joined only on an exact key; anything else is a suggestion to the owner.
3. **The current view.** Written from the timeline on request, or after several new lines. A person's edit is kept. A sentence whose evidence changed is marked.
4. **Export in the shape above,** so the owner's wiki and GBrain can read it. GBrain writes `<!-- timeline -->` and also accepts `--- timeline ---`; a plain `---` is not a separator except directly above a `## Timeline` heading.

Also useful: "what happened last week" over all subjects is the weekly page of [lab-3](ideas-memex-lab.md#lab-3), almost free.

**Done when:** an event told late appears at its real date; a correction leaves the old line in place; a purge leaves no trace of its item; a member who cannot see an item sees neither its line nor a sentence built on it.

## 2. Tell the model the dates <a id="gb-2"></a>

When answering, give the model today's date and the date of each item, so that "last month" and "yesterday" resolve correctly. GBrain measured 88.2% right answers against 74.2% without it. It costs nothing. Build it into written answers from the first day ([lab-1](ideas-memex-lab.md#lab-1)).

## 3. Who is waiting for whom <a id="gb-3"></a>

Plain rules over mail threads, no model: they asked and you have not answered for a day; you asked and nobody answered for three days. A reply closes it. Newsletters, automatic mail and calendar notices are left out. We take mail in already, but we would also need the sent mail, otherwise every thread looks unanswered. Shown in the daily digest.

## 4. Say where a text comes from when an agent reads it <a id="gb-4"></a>

Each result carries a label: confirmed by the owner, the owner's notes, written by an agent, from outside. Text from outside that reads like an order to an agent is flagged. In GBrain's tests, removing the labels made attacks succeed more often, and stricter blocking added no measurable benefit. Our mail and web pages come from strangers and are read by agents through MCP, so this is worth doing early. It is cheap: the source is known for every item.

## 5. Questions that stay answered <a id="gb-5"></a>

Pin a question. memex answers it with sources, marks a sentence when its evidence changes, and offers a new answer. This suits "what is the current plan for X?". It needs written answers first, and fits the timeline well. Refreshing costs money, so it follows our estimate rules.

## 6. Links between subjects as a way to search <a id="gb-6"></a>

Follow recorded links ("works at", "part of", "replaces") as a third list next to words and vectors. GBrain measured a gain from 0.66 to 0.72 in recall on relationship questions, and none worse. Only after subjects exist.

## Small

- <a id="gb-7"></a>**Reranking** the first 20 to 50 results with a small model ([models-2](Models.md#models-2)). First check that `#voyage` passes such requests, and measure on our golden set: recall is already 1.0 there, so only the order can improve.
- <a id="gb-8"></a>**Whole conversations in results.** For chat, return the whole exchange and not one message; in GBrain's development test that gave 445 right answers of 500 against 312.
- <a id="gb-9"></a>**Ask memex before the web.** Research should show what is already stored on the topic before it spends money.
- <a id="gb-10"></a>**Publish where we lose.** Their README lists the tests they fail. A good habit for our own scores.

## Where not to follow

- Its own report names weak points: renamed subjects, changed facts, order of events, disagreeing sources. Those are the cases a timeline is meant for, so a timeline alone is no guarantee. Measure ours on exactly these.
- Dozens of skills and scheduled jobs, and hundreds of settings. Our strength is that one person can understand the system.
- Files as the source of truth: our sources are mail and chat.

## One order for all three lists

parf's own key idea, the [IDEA](Idea.md), stands above this list: steps 3 to 5 are also its building blocks.

1. Clean page text ([wiki-1](ideas-llm-wiki.md#wiki-1), [lab-12](ideas-memex-lab.md#lab-12)) and source labels ([gb-4](#gb-4)).
2. The timeline of an item ([gb-1](#gb-1), step 1).
3. Written answers with sources and dates, measured ([lab-1](ideas-memex-lab.md#lab-1), [lab-2](ideas-memex-lab.md#lab-2), [gb-2](#gb-2)).
4. The timeline of a subject and its current view ([gb-1](#gb-1), steps 2 and 3). This replaces [wiki-2](ideas-llm-wiki.md#wiki-2).
5. The weekly "what changed" ([lab-3](ideas-memex-lab.md#lab-3)), then pinned questions ([gb-5](#gb-5)).
6. Waiting for whom ([gb-3](#gb-3)), and the hand-off to the wiki ([wiki-4](ideas-llm-wiki.md#wiki-4)).
