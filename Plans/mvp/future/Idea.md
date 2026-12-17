# memex FUTURE: the IDEA

🔑 parf's key idea for the future. Scheduled now: the web interface and IDEAs added by hand ([№M36](../TODO.md#M36), [№D58](../DECISIONS.md#D58)). Finding them automatically is not.

## What parf said (2026-12-16)

- "concept of "IDEA" - super set of document matching idea"
- "idea (auto created by analyzing docs). self appearing non obvious (non common knowledge) concept that works as a tag with special meaning"
- "Ideas should be presented as suggestions; checkboxes; once finalized they became (topic/category alike)"
- "allow to add idea manually"
- "add ideas to our web interface - same idea as with tags = BUT allow unlimited timeframe"
- "identify unique(somewhat) concepts so i can grep it; for sure i do not need general concepts - we have categories for this. idea - is much more precise"
- "более узкая тема(category) которую мы уловили" (a narrower topic, or category, that memex caught)
- Non-obvious is measured against the world first, not against what parf knows.
- One document is enough for an IDEA only if it is parf's own note ("only self"). Otherwise a second source is needed.

An earlier form is in the original design: "Auto-Merge Similar Items => Create ONE AI Super Item; ask for review" ([enrich-6](Enrichment.md#enrich-6)). An IDEA merges nothing: documents stay as they are, and one document may carry several IDEAs.

Everything below is 💬👾 the CEO agent's design from that discussion. parf has seen most of it in chat and has not approved the details.

## What it is

**A narrow topic that memex caught in the documents, with a precise name one can grep.**

| | Category | Tag | IDEA |
| --- | --- | --- | --- |
| Example | `ai` | `markdown` | `compiled truth`, `permission intersection` |
| Width | very wide | wide | one particular mechanism, method or principle |
| Comes from | a list made in advance | the summary | the text itself |
| Documents | a large share of all | many | a few |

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

## Next

1. parf marks the 46.
2. Join the different names of one concept, and look for each name in all documents.
3. Then decide on building the automatic part.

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
