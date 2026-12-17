# memex FUTURE: Enrichment

MVP page: [../Enrichment.md](../Enrichment.md). What FUTURE is and the rule it follows: [../FUTURE.md](../FUTURE.md). Item IDs (**enrich-N**) are anchors used by the coverage map.

Post-MVP scope for the enrichment pipelines and their runner. parf's rules stay: "pipelines у нас несколько и должны/могут идти паралельно - like AI summary, dedup, interlink, ranking, classification" ([№D23](../DECISIONS.md#D23)) and, for re-runs, "надо очень аккуратно - а то может быть дорого" ([№D24](../DECISIONS.md#D24)).

## Re-run guard: the parts the MVP leaves out

The MVP builds the guard "in the smallest honest form". The full guard, as written in the older subsystems spec:

- <a id="enrich-1"></a>**enrich-1** "A trial on a small sample (say 20 items) to compare old and new results before the full run." Source: the older plan's Subsystems.md pipelines, [../Enrichment.md](../Enrichment.md#not-in-mvp).
- <a id="enrich-2"></a>**enrich-2** "A run shows progress and money spent so far, and can be paused or cancelled; what is done stays done." Source: the older plan's Subsystems.md pipelines.
- <a id="enrich-3"></a>**enrich-3** Limits and scope beyond the MVP: "A spending limit per day and per run; a run that reaches it pauses and reports, it does not continue" (the MVP has the daily limit only); "the whole base needs the administrator"; the estimate also shows "how many model calls and tokens … and the expected time"; "Cheap pipelines first: a re-run of dedup, interlink or ranking reuses stored vectors and calls no model, so it can be run freely; summary, classification and embedding are the ones that cost." Source: the older plan's Subsystems.md pipelines.

## Duplicates and merging

- <a id="enrich-4"></a>**enrich-4** №Q52 residue (the MVP marks duplicates and merges nothing): exact duplicates (same content hash) merged automatically, near-duplicates marked `duplicate_of` and shown for review 🌟; everything automatic; mark only, never merge. Source: functionality.md №Q52, [../Enrichment.md](../Enrichment.md#not-in-mvp).
- <a id="enrich-5"></a>**enrich-5** A review queue for duplicates: "Duplicate review queue: merge, keep both, or mark as different" (web idea, agent's); "Needs you": items waiting for review (possible duplicates, untrusted senders, failed imports). The screens are [Web.md#web-13](Web.md#web-13). Source: web.md collections, web.md home.
- <a id="enrich-6"></a>**enrich-6** Merging into one item, from the original design: "Dedup - merge similar"; "Identify and Merge similar Contexts"; "Auto-Merge Similar Items => Create ONE AI Super Item; ask for review; auto close/delete non relevant items". The agent's gap note: "No auto `duplicate_of` / auto-merge into a super item". Source: ai-k-db.md task notes, wiki idea page ai-k-db maybe / probably not.

## Ranking

parf: "ranking !!". The MVP stores recency, source trust, duplicate and noise penalties and one importance level.

- <a id="enrich-7"></a>**enrich-7** №Q50 residue. Suggestion (agent's): "One score per (item, query): text match + vector similarity + recency decay + votes + source trust − duplicate / resolved / spam penalties, computed in SQL so every client gets the same order. Weights in configuration, per channel. `mx eval`-style measurement from `memex-kb` to tune them." Votes, resolved, per-channel weights and the measurement tool are post-MVP. Source: functionality.md №Q50.
- <a id="enrich-8"></a>**enrich-8** The original flags as ranking signals ([Core.md#core-6](Core.md#core-6)): user voting −2 … 2; urgency, "reset on read/ack"; timeless −3 … 3 with "3 = value do not decrease with time" and −3 decaying within 30 minutes (per-item decay); resolved "for issues; when set - downgrade weight"; spam "spam=3 excluded; other - depreciate weight"; archive excluded by default. From the product definition: "Old and resolved items lose weight over time." The agent's gap note: "Ranking model with time decay". Source: ai-k-db.md task notes, the older plan's README.md what it is.
- <a id="enrich-9"></a>**enrich-9** The original main idea: "Knowledge Ranking, Knowledge Salience, Epistemic Relevance"; "Ranking and relevance scoring". Source: ai-k-db.md task notes.
- <a id="enrich-10"></a>**enrich-10** ❓ №Q72 Is importance shared or personal? Options: one AI-assigned importance per item, plus a personal override per user 🌟; one value per item for everyone; fully personal, computed per user from what they read, vote on and follow ⭐. Web note: "is importance the same for everyone, or personal (what is important for one person may not be for another)?" The web idea's shape of the value (agent's): "*Importance*: a level per item (for example high / normal / low), set by AI from the ranking signals and changeable by a person." The MVP stores one importance level per item ([../Enrichment.md](../Enrichment.md)); its mark operations do not include changing it ([../Api.md](../Api.md)), though any manual override of a result is never overwritten by a re-run ([№H50](../DECISIONS.md#H50)). Source: functionality.md №Q72, web.md feeds.
- <a id="enrich-11"></a>**enrich-11** Open question from the original design page: "Where should ranking state live (votes, urgency, read, decay)? In `#rag` record fields, a sidecar KV, or wiki front matter?" Source: wiki idea page ai-k-db open questions.

## Classification and entities

- <a id="enrich-12"></a>**enrich-12** №Q73 residue (the MVP: a short list in settings the owner edits): "a category tree per team that the administrator edits; AI classifies into it and may propose new categories" 🌟; "free categories invented by AI"; "a fixed built-in list". Original: "AI-powered hierarchical classification". The agent's gap note: "No hierarchy, no per-type weighted prompts". Axes instead of a deeper tree: [cls-1](ideas-classification.md#cls-1). Source: functionality.md №Q73, ai-k-db.md task notes.
- <a id="enrich-13"></a>**enrich-13** Several classification approaches: "Generic classification: provide a list of types and classify the item into one of them"; "Dedicated type-specific prompts with weight and threshold" (April: "Specific Type - dedicated Prompt with Weight + threshold"); the result field `ai_weighted_classification`. Source: ai-k-db.md task notes, wiki idea page ai-k-db classification.
- <a id="enrich-14"></a>**enrich-14** Junk and spam detection: "AI-powered junk and spam detection", with a spam level 0 … 3 where 3 is excluded and lower values reduce ranking weight. The MVP has an "ignore" route and noise penalty only. Source: ai-k-db.md task notes.
- <a id="enrich-15"></a>**enrich-15** Entities as structured EIDs ([Core.md#core-4](Core.md#core-4)): the classification pipeline fills `eids` ("Outside-world knowledge <=> entity relationship"), so everything about a person, project or organization can be found by key. Source: ai-k-db.md task notes.

## Summaries and text

- <a id="enrich-16"></a>**enrich-16** №Q53 residue (the MVP: on arrival, trusted items only, model a setting): "on demand only"; "for everything, including untrusted items". Source: functionality.md №Q53.
- <a id="enrich-17"></a>**enrich-17** An alternative summary. Original, under "Maybe": "ai_summary_alt - alternative summary / embedding generate using different model, ASK NOT TO use same words as original one", giving a second embedding view; "Embeddings: semantic index for ai_summary field". The older pipeline table: embedding "re-run when the summary appears", i.e. vectors for the summary as well as the text (the MVP embeds the item's text). Source: the older plan's Subsystems.md pipelines,  ai-k-db.md task notes, wiki idea page ai-k-db maybe / probably not.
- <a id="enrich-18"></a>**enrich-18** Rewriting content. Original, under "Maybe": "AI rewrite content; meat bags suck - no-BS content generation out of input". Source: ai-k-db.md task notes.

## Interlink

- <a id="enrich-19"></a>**enrich-19** №Q51 residue (the MVP: on arrival, both ways, [№D25](../DECISIONS.md#D25)): "nightly full recompute"; "at query time only (nothing stored)". Source: functionality.md №Q51.
- <a id="enrich-20"></a>**enrich-20** Prior art noted on the original design page: nashsu/llm_wiki's "4-signal relevance graph (direct link ×3, source overlap ×4, Adamic-Adar ×1.5, type affinity ×1), Louvain clusters, an async *review queue* (≈ "ask for review" before merging), web clipper, local HTTP API + MCP, and cascade delete". Source: wiki idea page ai-k-db related.

## Extraction

- <a id="enrich-21"></a>**enrich-21** parf's open questions in the original design: "How to do OCR / PDF / HTML data extaction"; "Image classification". Source: ai-k-db.md task notes, wiki idea page ai-k-db open questions (his).

## Runner

- <a id="enrich-22"></a>**enrich-22** №Q83 residue (the MVP: queue in the database, [№H10](../DECISIONS.md#H10), [№H42](../DECISIONS.md#H42)). The suggestion with its reasons: "Inside the database (a jobs table with locking): nothing extra to install, survives restarts, visible in admin. A separate queue only if volume ever demands it." Source: subsystems.md №Q83.
- <a id="enrich-23"></a>**enrich-23** Pipelines added by third parties ("New pipelines are added without changing existing ones"; "a new enrichment is a new pipeline"). Source: [../Enrichment.md](../Enrichment.md#not-in-mvp), the older plan's Subsystems.md pipelines.
- <a id="enrich-24"></a>**enrich-24** LangChain as a possible toolkit, noted on the original design page: "a toolkit you could build memex's pipelines with, not a knowledge DB itself" (parf attached the link to the Asana task on 2026-04-14). Source: ai-k-db.md task comments, wiki idea page ai-k-db related.
- <a id="enrich-25"></a>**enrich-25** The order in which pipelines wait for each other, from the older spec ("Needs first"): "Pipelines with no unmet "needs first" start **at the same time** when an item is stored or changed. A pipeline that needs another's output starts when that output is ready. The item is usable at once; results appear on it as each pipeline finishes." The table as written:

| Pipeline | Produces | Needs first |
|---|---|---|
| **summary** | AI title and summary of the item | nothing |
| **classification** | category, tags, entities (people, projects, organizations) | nothing |
| **embedding** | vectors for the item's text and summary | nothing (re-run when the summary appears) |
| **dedup** | exact and near duplicates, `duplicate_of` | embedding |
| **interlink** | related items in both directions: the new item gets its neighbours and each neighbour gets the new item | embedding |
| **ranking** | importance and the stored ranking signals (recency decay, source trust, duplicate / resolved / spam penalties) | classification, dedup |

  The agent's note on what changed: in the MVP's enricher table, dedup finds "near copies by text fingerprints" ([../Enrichment.md](../Enrichment.md)) and so no longer needs embedding (the same page's purpose line still says embed is built "because dedup and the link enricher need it"); link still needs embed; the paid enrichers wait for "route decided" ([№H43](../DECISIONS.md#H43)). Ranking that waits for classification and dedup is not restated in the MVP, whose rank enricher stores signals only. Source: the older plan's Subsystems.md pipelines.
- <a id="enrich-26"></a>**enrich-26** Switching a pipeline off per source or per installation, from the older spec: "A pipeline can be switched off per source or per installation (a local install may run without AI summaries and still have search)." The MVP has the switch as a setting ([../Enrichment.md](../Enrichment.md) "Settings"). Open tension, flagged by the agent: parf made classification and summary required enrichments ([№D39](../DECISIONS.md#D39): "required enrichments - classification and summary"), so an install "without AI summaries" contradicts №D39 unless "required" means "for every item that is enriched at all", as the MVP reads it; the per-source side is №Q99 in the MVP. Source: the older plan's Subsystems.md pipelines.
