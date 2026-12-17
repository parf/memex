# memex FUTURE: the IDEA

🔑 parf's key idea for the future. Scheduled now: the web interface and IDEAs added by hand ([№M36](../TODO.md#M36), [№D58](../DECISIONS.md#D58)). Finding them automatically is not.

## What parf said (2026-12-16)

- "concept of "IDEA" - super set of document matching idea"
- "idea (auto created by analyzing docs). self appearing non obvious (non common knowledge) concept that works as a tag with special meaning"
- "Ideas should be presented as suggestions; checkboxes; once finalized they became (topic/category alike)"
- "allow to add idea manually"
- "add ideas to our web interface - same idea as with tags = BUT allow unlimited timeframe"
- Non-obvious is measured against the world first, not against what parf knows.
- One document is enough for an IDEA only if it is parf's own note ("only self"). Otherwise a second source is needed.

An earlier form is in the original design: "Auto-Merge Similar Items => Create ONE AI Super Item; ask for review" ([enrich-6](Enrichment.md#enrich-6)). An IDEA merges nothing: documents stay as they are, and one document may carry several IDEAs.

Everything below is 💬👾 the CEO agent's design from that discussion. parf has seen most of it in chat and has not approved the details.

## What it is

| | Says | Example |
| --- | --- | --- |
| Category, tag | what field it is in | "databases" |
| Subject ([gb-1](ideas-gbrain.md#gb-1)) | who or what it is about | GBrain, a product |
| **IDEA** | **a claim or a technique one could disagree with** | "rewrite the summary, only append to the evidence" |

Three tests: an expert could disagree with it; a model does not give it when asked the question without the document; it makes sense outside its document.

## Life of an IDEA

1. **Seed.** Analysis of a document writes down 0 to 3 thoughts, each with an exact quote. Zero is normal. Seeds are not shown.
2. **Suggestion.** A seed from parf's own note, or the same thought in two independent sources. Copies and retellings of one source count once.
3. **Review.** A list with checkboxes: name, one sentence, documents with quotes. The name can be edited. It can use the Proposals folder that new categories already use.
4. **Final.** Works like a category: filter, search, and new documents are matched to it. Before this it appears nowhere else.
5. **Rejected.** Remembered, and not suggested again in other words.

**By hand:** `mmx idea "…"`, or a button on an item, where selected text becomes the quote. It is final at once; the tests and the second source do not apply. Documents that match are offered with checkboxes. If a similar IDEA exists, memex asks whether to join them.

**Private items:** an IDEA, its counts and its quotes must not reveal an item to someone who may not see it.

## First trial, 2026-12-16

50 documents (wiki pages and saved pages; no mail or chat), no code changed, about $0.12.

| Step | Left |
| --- | --- |
| Thoughts found | 83, from 44 of the 50 documents |
| With an exact quote | 82 |
| Groups of the same thought | 15 |
| Groups with two independent sources after a strict check of quotes | 7 |
| Of these, not fully covered by common answers | **1** |
| From parf's notes, not fully covered | 6 of 12 |

What it taught:

- **The filter is needed.** Without it there would be 80 suggestions, most of them ordinary.
- **Grouping makes thoughts bland.** One sentence that is true of two documents loses what was sharp in each. Keep the sharpest original wording as the IDEA and match others to it.
- **The blind test is not settled.** It rejected "knowledge must outlive any AI model", which may be right. It also kept plain engineering choices. "Not in the common answers" is not the same as "interesting". parf's marks must decide how strict it is.
- **The documents matter.** Most were descriptions of tools, written by an agent. Essays, talks and parf's own notes should hold more.

## Next

1. parf marks the list from the trial: strong or banal.
2. Second trial with his marks as examples, the sharpest wording kept, and more of his own notes.
3. Build only if he finds most of the second list worth a checkbox.

## Later ideas

- **Bridge:** rank higher an IDEA that joins distant fields.
- **You were earlier:** tell parf when a thought from his old note appears elsewhere.
- **Opposites:** two documents that claim the contrary.
- **Crossing:** what follows if two IDEAs with no common document are combined?
- **Gap:** an IDEA with no objections is a topic for research.
- **Ageing:** an IDEA that has become common knowledge is archived.

## Open

- ❓ **idea-q5** Claims only, or techniques too? The trial took both.
- ❓ **idea-q6** Is a final IDEA private to its owner or visible to the team? Suggestion: private until shared.
