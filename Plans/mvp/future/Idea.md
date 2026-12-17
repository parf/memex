# memex FUTURE: the IDEA

🔑 parf's key idea for the future. Scheduled now: the web interface and IDEAs added by hand ([№M36](../TODO.md#M36), [№D58](../DECISIONS.md#D58)). Finding them automatically comes next ([№M37](../TODO.md#M37)).

## What parf said (2026-12-16)

- "concept of "IDEA" - super set of document matching idea"
- "idea (auto created by analyzing docs). self appearing non obvious (non common knowledge) concept that works as a tag with special meaning"
- "Ideas should be presented as suggestions; checkboxes; once finalized they became (topic/category alike)"
- "allow to add idea manually"
- "add ideas to our web interface - same idea as with tags = BUT allow unlimited timeframe"
- "identify unique(somewhat) concepts so i can grep it; for sure i do not need general concepts - we have categories for this. idea - is much more precise"
- "более узкая тема(category) которую мы уловили" (a narrower topic, or category, that memex caught)
- "да - ближе; но не так сильно категорично (может быть больше) но точно меньше категорий (и скорее всего перпендикулярна к ним)" (closer, but less strict: it may be larger, surely smaller than a category, and most likely perpendicular to categories)
- "what topics make this doc unique"
- Shown one document with kinds of IDEA to choose from: "D > C, A", then "c & a are ok too; but not as good as D". D = a narrow topic ("memory for AI agents", "personal knowledge base"), C = what sets the document apart ("versioned knowledge histories"), A = an exact term ("compiled truth"). B, a general principle ("the source of truth outlives any tool"), was not chosen.
- Non-obvious is measured against the world first, not against what parf knows.
- One document is enough for an IDEA only if it is parf's own note ("only self"). Otherwise a second source is needed.

An earlier form is in the original design: "Auto-Merge Similar Items => Create ONE AI Super Item; ask for review" ([enrich-6](Enrichment.md#enrich-6)). An IDEA merges nothing: documents stay as they are, and one document may carry several IDEAs.

Everything below is 💬👾 the CEO agent's design from that discussion. parf has seen most of it in chat and has not approved the details.

## What it is

**A topic that memex caught in the documents, narrower than a category and cutting across categories, with a name one can grep.** It answers: what makes this document unique?

Three kinds, in this order:

1. **Narrow topic**, a noun phrase: "persistent agent memory", "coding agent permissions". The main kind, suggested first.
2. **What sets a document apart** from similar ones: "versioned knowledge histories". Suggested less, listed lower.
3. **An exact term** from the text: "compiled truth". The same.

A general principle or slogan is not an IDEA.

| | Category | Tag | IDEA |
| --- | --- | --- | --- |
| Example | `ai` | `markdown` | `persistent agent memory`, `coding agent permissions` |
| Width | very wide | wide | a narrow topic, seen in documents about different products |
| Comes from | a list made in advance | the summary | the text itself |
| Documents | a large share of all | many | about 2 to 25; it may grow |

It holds:

- **a name**, copied exactly from a document;
- **other names** for the same thing, also from the documents;
- **a meaning**, one sentence;
- **its documents**, each with the quote.

Not an IDEA: a general term ("caching"), the name of a product, company or person ([core-4](Core.md#core-4)), and ordinary words that match unrelated texts.

## Life of an IDEA

1. **Seed.** Analysis of a document writes down 0 to 4 concepts, named exactly as in the text. Code checks that the name is there, and counts by plain search how many documents have it. Too many means it is general. Zero is normal. Seeds are not shown.
2. **Suggestion.** A seed from parf's own note, or the same concept in two independent sources, under any of its names. Copies and retellings of one source count once.
3. **Review.** A list with checkboxes: name, one sentence, documents with quotes. The name can be edited. It can use the Proposals folder that new categories already use.
4. **Final.** Works like a category: filter, search, and new documents are matched to it. Before this it appears nowhere else.
5. **Rejected.** Remembered, and not suggested again in other words.

**By hand:** `mmx idea "…"`, or a button on an item, where selected text becomes the quote. It is final at once; the tests and the second source do not apply. Documents that match are offered with checkboxes. If a similar IDEA exists, memex asks whether to join them.

**Private items:** an IDEA, its counts and its quotes must not reveal an item to someone who may not see it.

## Trials, 2026-12-16

**First: general thoughts. Wrong target.** 50 documents, $0.12. The model was asked to write each thought as a general sentence. Of 83 thoughts, 7 were shared by two sources and only 1 was not common. Generalizing removed what was precise.

**Second: exact names. Works.** 136 wiki and saved pages, $0.11, no code changed.

| Step | Left |
| --- | --- |
| Different terms found (36 pages had none) | 209 |
| Present word for word in the document | all but 1 of 213 |
| Precise, by a stronger model | 47 |
| Removed as general / a product or option name / ordinary words | 79 / 47 / 36 |
| Precise and in at most 6 documents | **46** |
| Of these, in two or more documents | 7 |

Examples: compiled truth, commit-boundary context compaction, gap-aware synthesis, two-axis memory, Efraimidis–Spirakis key, deny > ask > allow, TTL'd event keys + last-ID per client.

What it taught:

- **Other names are necessary.** "RRF" was found in 4 documents and "Reciprocal Rank Fusion" in 3 others. It is one concept in 7 documents, and neither search finds them all.
- **Two sources is a strict rule.** 39 of 46 are in one document only. Such concepts could be kept as seeds and found by search, without being suggested.
- **The model cannot tell whose idea it is.** It marked two concepts of another project as parf's own. Use the place of the document (his notes) and not the model's opinion.
- **Some are known terms of a field** (BM25F, Elm Architecture). They are precise and can be grepped, but not new. Whether they count is idea-q7.

**Third: the middle level, two ways.** The same pages without three index pages (133).

| | From above | From below |
| --- | --- | --- |
| How | a stronger model joins all found concepts into 25 topics; a word search finds documents; a small model checks each hit | each document is compared with its 6 most similar ones: what sets it apart? Then equal topics are joined |
| Result | 14 topics with 3 to 15 documents, 10 of them in both `ai` and `software` | 356 topics, 27 shared by 2 to 4 documents, 10 in both categories |
| Good | real threads across products | names as a person would search: "durable pubsub", "weighted sampling" |
| Bad | some names read like slogans | joins little; some topics are only features |
| Cost | $0.06 | $0.12 |

Best of the first: isolated work lanes (15 documents), portable source of truth (10), fuse complementary rankings (9), scope follows identity (5), fail closed unattended (4), pay setup once (4: PHP JIT, prompt caching, local models).

**A word search alone is not enough:** of 211 hits, 92 were confirmed when the text was read.

parf's answer to this trial was "no not really": the threads were principles, not topics.

**Fourth: narrow topics. Closest so far.** The same 133 pages, $0.14. Each document gets 1 to 3 narrow topics; a stronger model joins them into one list; then every document is checked against the whole list.

| | |
| --- | --- |
| Topics in the list | 52 |
| With two or more documents | 49, the largest has 20 |
| Pages with at least one | 113 of 133 |
| In both `ai` and `software` | 19 of 49 |

Examples: coding agent orchestration (20), personal knowledge bases (12), persistent agent memory (8), hybrid search (7), coding agent permissions (5), reliable worker queues (2). Each has other names ("durable agent memory", "cross-session agent memory").

Weak points:

- **Several are nearly the same:** "personal knowledge bases" and "markdown knowledge bases", or the four about agent workspaces.
- **parf's own notes fall out.** Of the 20 pages with no topic, several are his own ideas, because nothing else is about the same thing. His notes need an IDEA even when they are alone, as he decided.
- The names are the model's wording, not always words of the text. Search must use the other names too.

**The way to build it** (💡 CEO): as in the fourth trial. A new document is checked against the list; what fits nothing waits as a seed until a second document, or is suggested at once if it is parf's own note. Kinds 2 and 3 come from comparing the document with its neighbours.

**Fifth: join the near copies, add parf's notes.** parf: "Их надо объединять = great idea", and on the list: "i like what i see now". Cost $0.01.

- Of 49 pairs of close topics, the model called none the same and 5 **a part of** the other. So topics are nested, not melted together: "personal knowledge bases" (15) holds "markdown knowledge bases", "knowledge base retrieval" and "knowledge base classification". The list is shorter and nothing is lost.
- Two topics with nearly the same documents are nested too, because two filters with one result do not help.
- All 8 of parf's own idea pages now have an IDEA. Three stand alone: in-memory key-value stores, php database layers, adaptive rate monitoring.
- Result: **46 IDEAs** for 133 pages, 43 of them with two or more documents.

## Next

The web interface and IDEAs by hand: [№M36](../TODO.md#M36). Then finding them automatically: [№M37](../TODO.md#M37).

## Later ideas

- **Bridge:** rank higher an IDEA that joins distant fields.
- **You were earlier:** tell parf when a thought from his old note appears elsewhere.
- **Opposites:** two documents that claim the contrary.
- **Crossing:** what follows if two IDEAs with no common document are combined?
- **Gap:** an IDEA with no objections is a topic for research.
- **Ageing:** an IDEA that has become common knowledge is archived.

## Open

- ✅ **idea-q5** Claims or techniques? Neither as such: a precise named concept (parf, 2026-12-16).
- ❓ **idea-q7** Does a precise but well-known term (BM25F) count, or only what is new? Suggestion: it counts, ranked below the rare ones.
- ❓ **idea-q6** Is a final IDEA private to its owner or visible to the team? Suggestion: private until shared.
