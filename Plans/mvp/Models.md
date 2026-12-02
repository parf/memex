# Models

Subsystem 5 of [the MVP plan](README.md); called AI before [№D34](DECISIONS.md#D34). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

The one door to models. Enrichment, the AI Research Assistant and search say what they need (a classification, a text, vectors); this subsystem knows where to get it, counts what it costs, and refuses when it must. It never decides when to run.

## MVP slice

- One way out: the bus agent `#ai@<host>`. Jev for pre-classification through it is decided ([№D31](DECISIONS.md#D31)); text and embeddings through the same agent are a hypothesis ([№H4](DECISIONS.md#H4)) that [№M0](TODO.md#M0) tries ([№Q89](QUESTIONS.md#Q89)).
- **A check before every call** ([№H34](DECISIONS.md#H34)): the item's source must allow external models and the item must be trusted; otherwise no call is made.
- **Money is reserved, then settled** ([№H47](DECISIONS.md#H47)): the estimated cost is taken from the daily limit before the call and corrected after, so parallel jobs cannot overshoot. When the limit is reached, calls are refused with a clear reason and the work waits until it resets.
- The instructions given to models, kept in one place with a version. Every result is returned with the model ID, the instruction version and the input hash ([№H50](DECISIONS.md#H50)).
- **Outputs are checked by code** before anyone uses them: fixed shapes and lengths, values only from the configured sets ([№H48](DECISIONS.md#H48)).
- Item text is sent as inert text: material to work on, never instructions. Models get the masked derived text where the secret scan made one, never the original ([№H51](DECISIONS.md#H51)).
- Text longer than the model-input cap is cut, and the cut is recorded with the result ([№H36](DECISIONS.md#H36)).
- The usage record: every model call and every fetch, with purpose, size, cost and the bus message ID of the call ([№H55](DECISIONS.md#H55)); never the text. Cost per item and per research run is read from it.

## Already have

- `#ai@<host>`, according to its documentation: text, typed decisions with Jev (several questions in one request), embeddings, a model list with prices, cost reported per answer.
- Jev in daily use for `#rag/memex` (the wiki's setup record).
- From the AB expert review r1, §4: `#ai` runs two processes today, one request each. That is a setting, raised together with the executor pools; an `#ai/memex` instance with its own provider key and that key's spend limit is an optional hard backstop for money ([№H61](DECISIONS.md#H61)).
- To verify in [№M0](TODO.md#M0): that an embedding model is configured on `#ai@<host>`, and what one Jev call can answer.

## Data

- **Needs:** the right to ask `#ai`; the prices it reports.
- **Defines and writes:** the store of model instructions and their versions (the text of each is defined by the subsystem that uses it); the usage record; the daily limit and what is left of it, reservations included.
- **Settings:** which model serves which purpose; the daily limit. The name of the model agent is an installation setting of [Core.md](Core.md).
- **Secret names:** none held by memex. `#ai` holds `OPENROUTER_API_KEY` itself ([Secrets.md](Secrets.md)). The third option of [№Q89](QUESTIONS.md#Q89) would add memex's own provider keys.

## Interfaces

Called by [Enrichment.md](Enrichment.md), [Research.md](Research.md) and [Search.md](Search.md) (to turn a query into a vector; the query is the asker's own text). Usage figures are read through [Api.md](Api.md) by web and CLI.

## Depends on

[Core.md](Core.md), [Storage.md](Storage.md), the transport half of [Bus.md](Bus.md).

## Not in MVP

Kept for later in [future/Models.md](future/Models.md).

- Local models, reached as Agent Bus agents. Calling a provider directly from memex is superseded by [№D37](DECISIONS.md#D37). A local embedding model would let sources with external models off still get vectors.
- Reranking of search results by a model.
- Written answers to questions ([№H15](DECISIONS.md#H15)).
- A class of item that may be enriched only by a local model: in the MVP the choice is all or nothing per source.
