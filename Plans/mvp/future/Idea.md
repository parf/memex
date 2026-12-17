# memex FUTURE: the IDEA

parf, 2026-12-16: **"key/future idea - concept of "IDEA" - super set of document matching idea"**

An earlier form is in parf's original design: "Auto-Merge Similar Items => Create ONE AI Super Item; ask for review" ([enrich-6](Enrichment.md#enrich-6)), next to "Identify and Merge similar Contexts" ([gen-2](../FUTURE.md#gen-2)).

Everything below is 💬👾 the CEO agent's reading and suggestions, 2026-12-16. parf has not confirmed it, and nothing is scheduled.

## The reading

Today the document is the largest thing memex knows. An **IDEA** is the level above: one thought, and every document that matches it, whatever its source, wording or date. Documents keep arriving; the IDEA stays and grows.

Unlike the Super Item, an IDEA merges nothing and closes nothing. The documents stay as they are, and one document may belong to several IDEAs.

## How it differs from what we have

| | Says | Example |
| --- | --- | --- |
| Category, tag | what field it is in | "AI", "databases" |
| Related items | these two are alike | item 327 and item 328 |
| Subject ([gb-1](ideas-gbrain.md#gb-1)) | who or what it is about | GBrain, a product |
| Saved search | these words match now | "llm wiki" |
| **IDEA** | **what is being claimed or proposed** | "An AI should maintain the knowledge base, not the person" |

A subject is a thing; an IDEA is a statement about things. That is why documents about different subjects can share one.

## An example from today

IDEA: *an AI maintains the knowledge base; the person only supplies and asks.*

| Item | Its role |
| --- | --- |
| 213, parf's original memex design | origin |
| 327, the LLM wiki guide | same idea, for Markdown files |
| 328, GBrain | same idea, built for agents |
| 324, the memex-lab journal | same idea, for a personal journal |

No category, tag or subject brings these four together. The IDEA does, and it shows who said it, when, and how they differ.

## What an IDEA holds

- **A statement:** one or two sentences. Its vector is what documents are matched against.
- **Its documents, each with a role:** origin, supports, contradicts, example, variation. Each with a quote that shows why it matches.
- **A current view:** what is known, what is disputed, what is open. Every sentence points to documents.
- **A timeline:** when it first appeared, and how it changed ([gb-1](ideas-gbrain.md#gb-1)).
- **A state:** new, exploring, adopted, dropped.
- **Links to other IDEAs:** part of, opposite of, grew out of.

## How it could work

1. **A person creates it:** `mmx idea "…"`, or a button on an item.
2. **memex collects:** hybrid search finds candidates, then one model call judges each candidate's role and quote. An estimate comes first.
3. **New arrivals are compared** with the existing IDEAs by vector, which costs almost nothing. Only close ones go to the model.
4. **The owner corrects.** A removed document stays removed, as with categories.
5. **Later, memex proposes:** "these five items share an idea". It is never created without a yes.

`mmx r` on an IDEA then looks for what is missing: who disagrees, who has built it.

## Why it can be the key concept

It changes the question from "which documents mention this?" to "what do we know about this idea, where did it come from, and does it hold?" It also gives the other plans a home: written answers, timelines, pinned questions and the weekly page all need something larger than a document to attach to.

## The hard parts

- **How wide is an idea?** Too wide and it is a category; too narrow and it is one document. Let a person set the statement first, and measure on a few real ones before memex proposes any.
- **Alike is not agreeing.** Vectors put "X works" next to "X does not work". The role must come from a model that reads the text.
- **Private items.** An IDEA is seen through its reader's rights: the documents, the counts and the current view must not reveal an item the reader may not see.
- **Two IDEAs that are one.** Merging is a suggestion to the owner, and it can be undone.

## A small first test

Pick three real ideas of parf's. Write each statement by hand, collect by search, let a model give roles, and have parf mark right and wrong. No new screens and no schema change. It is worth building if most of the documents are right and parf finds at least one he had forgotten.

## Questions for parf

- ❓ **idea-q1** What is an IDEA first: a thought of yours that memex gathers evidence for 🌟, or a thought memex discovers in the documents by itself? The first is simpler and gives the second something to learn from.
- ❓ **idea-q2** Must a document that argues against the idea be part of it? Suggestion: yes, with the role "contradicts".
- ❓ **idea-q3** Is an IDEA private to its author, or shared with the team from the start? Suggestion: private, shared on purpose.
- ❓ **idea-q4** Which three ideas should be the test?
