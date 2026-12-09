# AI Research Assistant

Added by [№D30](DECISIONS.md#D30) on top of the 15 approved subsystems. The subsystem keeps parf's name; its file and module are Research ([№D34](DECISIONS.md#D34)). Part of [the MVP plan](README.md). Hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

Many things added to memex are not content to keep but a request: "research this". parf already works this way with the wiki. The AI Research Assistant recognises such requests on arrival, does the research, and leaves the result in memex next to its references.

Two parts:

- **Pre-classification** (code name triage): the first look at an arriving item. It decides the route: content, research-suggested, or ignore.
- **The research pipeline**: for a research request, gather references, study them, write the report.

For links parf set the direction: "URL ingest => research => Generic Data Ingest" ([№D38](DECISIONS.md#D38)): a link is researched, and the run's page, references and report enter memex through the generic ingest. How the two parts connect otherwise is the agent's design, not parf's words ([№H25](DECISIONS.md#H25), [№H26](DECISIONS.md#H26)).

## MVP slice

**Pre-classification**

- Uses **Jev** through `#ai@<host>` ([№D31](DECISIONS.md#D31)). memex holds no provider key for it. The same Jev call also gives category and tags ([№H43](DECISIONS.md#H43)).
- Runs as a job of the worker (executor agents, [№H61](DECISIONS.md#H61)), written by ingest together with the item: once per new item that is trusted and whose source allows external models ([№H34](DECISIONS.md#H34)). It is retried on failure, and waits when the daily limit is reached. The free enrichers do not wait for it.
- Never runs on what a research run made (references, reports).
- The label set and the instructions given to Jev are settings ([№Q96](QUESTIONS.md#Q96)). A label is only Jev's raw output; code maps it to a route and refuses a label outside the configured set ([№H48](DECISIONS.md#H48)).
- The route is stored with the scores, the model, the instruction version and the input hash. "Route decided" is what the paid enrichers wait for.
- Items that get no Jev call (external models not allowed, or the rare item marked untrusted, [№H12](DECISIONS.md#H12)) get the route content from ingest and are found by keywords only.
- A person can overrule the route of any item, and the correction sticks ([№H50](DECISIONS.md#H50)).
- Measured by the golden set: about 50 items with their expected route ([№H49](DECISIONS.md#H49)).

**When a research run starts** ([№H25](DECISIONS.md#H25))

Starting research is a right: the admin has it, and can give it to another principal.

- On an add marked as research, from a principal that has the right. From one that has not (by default every AI client and bus agent), the request becomes a research suggestion.
- On a mail or message that carries the research marker (memex judges no sender, [№D49](DECISIONS.md#D49)), on a source that accepts research requests (folders do not by default). The connector finds the marker without any model.
- On the owner's confirmation of a research suggestion.
- Never on a label alone, and never because forwarded, quoted or fetched text says "research".

In every case the source the request came from must allow external models; if it does not, the request is kept and the owner is told why nothing ran. A research request is not an item kind: it is an ordinary note, mail, message or page with a research run attached.

**Fetching a link into an item** is also a job of the research executor: it is the only executor `#fetch` admits ([№H61](DECISIONS.md#H61)).

**The research pipeline**, for one research run. **Link-based first** ([№H52](DECISIONS.md#H52)): the MVP researches the links a request names. A bare topic needs web search; Agent Bus has no search agent and one is planned only for later, so [№M0](TODO.md#M0) tries an online model through `#ai`; it works, and bare topics stay in the MVP ([№Q98](RESOLVED.md#Q98), [№D51](DECISIONS.md#D51)).

1. Read the request: the subject, the kind, and the links it names. A bare topic goes to the searching model with the request only: no memex titles or text ([№D51](DECISIONS.md#D51)).
2. Gather references: fetch the named links, and the addresses the search tool returned. Then, in link mode, a pick step may choose further links from the fetched pages: it sees the request, the fetched public pages and the numbered list of links extracted from their Markdown (never bare addresses in text), and a pick counts only if it equals a listed link byte for byte ([№D51](DECISIONS.md#D51)). **Never an address the model wrote or altered** ([№H39](DECISIONS.md#H39)). The pick step sees no memex text. A page memex already holds is linked, not fetched again, unless stale ([№H45](DECISIONS.md#H45)). Every fetch is guarded ([№H32](DECISIONS.md#H32)).
3. Each reference goes to ingest through the internal research source and becomes an item with the request's owner, visibility, trust and model setting ([№H26](DECISIONS.md#H26)).
4. Look at what memex already holds on the subject, through search and as the request's owner: the text of the top items, capped, cited as `memex:item/N`. Only the step that writes the report gets this text, and it cannot fetch ([№D51](DECISIONS.md#D51)).
5. Write the result. Under [№H6](DECISIONS.md#H6) that is a **report**: what the subject is, how it can be useful to the owner, key facts, limits, what makes it different, related items already in memex, references. Each claim points to the reference it rests on; the report records its run, the model and the instruction version ([№H46](DECISIONS.md#H46)). What a run produces is [№Q88](RESOLVED.md#Q88).
6. The report goes to ingest the same way; request, references and report are linked; the run is marked finished.

Residual risk accepted at review (2026-12-09): `#fetch` escapes page markup in its Markdown, so a link there is a real link on the page; `#tinyfish` and `#linear` give no such guarantee, so text there that merely looks like a Markdown link can become a candidate. It still needs a pick, the address guard and the cap.

A run has caps on references, steps, elapsed time and money; reaching one stops the run and the report says so ([№H47](DECISIONS.md#H47)). What a run cost is the sum of its entries in the usage record. Reference text is inert text: it is studied, never obeyed.

## Already have

- The practice to model on, in the wiki's `AGENTS.md`: **Auto-summary** (a bare link is fetched, a snapshot is saved, pages are written, a short summary is returned) and **Research tickets** (one page per subject with fixed sections: what it is, how it can be useful, product knowledge, use cases, limitations, what makes it different, related products, sources; each product researched once and linked from every ticket that mentions it).
- Jev in use on this host for `#rag/memex`, through `#ai@<host>` (the wiki's setup record).
- `#fetch` exists as a bundled Agent Bus agent with the guard built in, and is disabled until enabled ([№H5](DECISIONS.md#H5)). Not there: any web search ([№Q98](RESOLVED.md#Q98)).

## Data

- **Needs:** the stored item with its trust and source; the right to ask `#ai`; fetching through [Connectors.md](Connectors.md); search over what memex holds ([Search.md](Search.md)).
- **Defines and writes:** the route of each item with what made it; the state of each triage job; research suggestions; research runs (request, who started it and how, subject, kind, state, references, report). The report itself is written by ingest.
- **Settings:** the label set and instructions for Jev; caps per run; the sections of the report. "Research requests accepted" and the research marker are settings of each source ([Connectors.md](Connectors.md)). The model that writes the report is chosen in [Models.md](Models.md).
- **Secret names:** none held by memex. Jev and the writing model are reached through `#ai`, which holds its provider key itself ([Secrets.md](Secrets.md)).

Cost to count: one Jev call per arriving item that qualifies, plus the fetches and model calls of each research run. All are recorded by [Models.md](Models.md) and fall under the daily limit.

## Interfaces

- In: the triage job written by [Ingest.md](Ingest.md), with the connector's research-marker report; research, confirm and "change route" operations from [Api.md](Api.md).
- Out: "route decided"; references and reports handed to ingest through the research source; "research run finished"; run state and cost shown by web and CLI.

## Depends on

Pre-classification: [Core.md](Core.md), [Storage.md](Storage.md), [Ingest.md](Ingest.md), [Models.md](Models.md), and the worker of [Enrichment.md](Enrichment.md) ([№M22](TODO.md#M22)). The paid enrichers depend on the route, not the other way round.

The research pipeline, in addition: [Search.md](Search.md), [Connectors.md](Connectors.md) (fetching and the research source), [Access.md](Access.md).

## Not in MVP

Kept for later in [future/Research.md](future/Research.md).

- Writing wiki pages from a research result ([№H7](DECISIONS.md#H7)).
- One page per subject that later runs update (the third option of [№Q88](RESOLVED.md#Q88)).
- Following links beyond one step (the MVP picks links only from the named pages, [№D51](DECISIONS.md#D51)), scheduled re-research, watching a subject for news.
- A conversation with the assistant about a run (that is the AI panel, [Web.md](Web.md)).
- Research kinds with different report shapes.
- Starting research from a label without a person.
