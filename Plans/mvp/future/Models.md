# memex FUTURE: Models

MVP page: [../Models.md](../Models.md). What FUTURE is and the rule it follows: [../FUTURE.md](../FUTURE.md). Item IDs (**models-N**) are anchors used by the coverage map.

Post-MVP scope for the one door to models.

## Models and providers

- <a id="models-1"></a>**models-1** Calling a provider directly, and local models. parf's open question in the original design: "what models to use local / remote"; workstream "Embedding generation, including local embedding options" (April: "Embedding generation (many ways incl local)"); №Q53 suggestion "model configurable (local or API)"; the third option of [№Q89](../QUESTIONS.md#Q89), "**Own provider keys inside memex**: adds new secrets and a second way to spend money; its one advantage, working without Agent Bus, no longer counts after [№D37](../DECISIONS.md#D37)". Source: ai-k-db.md task notes, functionality.md №Q53, [../Models.md](../Models.md#not-in-mvp).
  > 💬👾 (2026-12-01) Calling a provider directly in order to work without Agent Bus is superseded by [№D37](../DECISIONS.md#D37); local models stay wanted, reached as Agent Bus agents.
- <a id="models-2"></a>**models-2** Reranking of search results by a model. The subsystem split gives ai "one interface to models (text, embeddings, rerank)"; `#rag` already has "optional Voyage rerank". Source: the older plan's Subsystems.md, wiki idea page ai-k-db coverage table, [../Models.md](../Models.md#not-in-mvp).
- <a id="models-3"></a>**models-3** The model side of generated answers ([№H15](../DECISIONS.md#H15)); the feature is [Search.md#search-1](Search.md#search-1). Source: [../Models.md](../Models.md#not-in-mvp).
- <a id="models-4"></a>**models-4** A class of text that must never reach an outside provider; "the MVP has no such class of item; everything enriched goes to the provider behind `#ai`". Source: [../Models.md](../Models.md#not-in-mvp) (no older source; an MVP-page item).
- <a id="models-5"></a>**models-5** NotebookLM, listed by parf among the open questions of the original design. Source: ai-k-db.md task notes.

- <a id="models-8"></a>**models-8** Batch calls at half price for work that can wait. parf (2026-12-02): "The OpenAI Batch API lets you send large groups of asynchronous API requests in a single file at 50% lower cost than standard synchronous calls, with a guaranteed 24-hour completion window. It is ideal for offline tasks like dataset classification, bulk embeddings, evaluations, and large-scale content generation." Fits memex's backlogs and first loads (an estimate already holds them, [№H24](../DECISIONS.md#H24)), re-derivation of stale results, and golden-set runs; not new single items, which should stay quick. Needs batch support in `#ai` (submit a file, poll, fetch results), so the estimate can offer "now" or "within 24 h at half price". Source: parf's message.

## Per-channel AI configuration and prompts

- <a id="models-6"></a>**models-6** Per-channel AI settings: "Per-channel AI settings: models, tasks"; "Support complex AI configuration per channel"; "Example: use a cheaper model for email classification and a more capable model for an Obsidian vault" (April: "use cheap model for email classification, use expensive one for Obsidian vault"); "Custom prompts per channel". The MVP has one model per purpose for the installation. Source: ai-k-db.md task notes, wiki idea page ai-k-db channels.
- <a id="models-7"></a>**models-7** Prompt management: the original workstream "Web UI for classification and prompt management" (April: "Web Interface for Classification and Prompt Update"); the agent's gap note "Prompt-management UI". The screen is [Web.md#web-17](Web.md#web-17). Source: ai-k-db.md task notes.
