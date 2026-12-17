# Ideas for classifying and managing knowledge: personal and company

💬👾 Written by the CEO agent on 2026-12-16 on parf's request: "general ideas for knowledge classification / management (focus on personal/company)". Suggestions, nothing is scheduled. Companions: [Idea.md](Idea.md), [ideas-gbrain.md](ideas-gbrain.md).

Based on web searches, mostly summaries and not full papers. What is our own conclusion is marked "for memex".

## The problem here

Of 199 wiki and saved pages checked on 2026-12-16, the first category was `software` for 139, `ai` for 58, and something else for 2. A category that holds most of everything does not help to find anything. Splitting it further into subjects helps only partly, because the subject is only one of the questions people ask.

## What others learned

| Approach | Main thought | For memex |
| --- | --- | --- |
| [Facets](https://wikipedia.com/wiki/Facet_analysis) (Ranganathan) | describe a thing on several independent axes, not by one place in one tree | **the base of everything below** |
| [PARA](https://dev.to/rosgluk/para-method-for-engineers-organize-knowledge-by-action-1npg) (Forte) | sort by use: project, area, resource, archive | one axis: what is it for, now. Known weak point: "area" and "resource" are hard to tell apart |
| [Zettelkasten](https://zettelkasten.de/posts/building-a-second-brain-and-zettelkasten/) | one thought per note, linked; made for new thoughts, not for filing | close to our IDEA |
| [Diátaxis](https://diataxis.fr/) | four kinds of text for four needs: tutorial, how-to, reference, explanation | an axis: what kind of knowledge |
| [Decision records](https://www.martinfowler.com/bliki/ArchitectureDecisionRecord.html) | a decision is kept with its reasons; a new one supersedes it and links to it | decisions are the most valuable company knowledge, and usually lost in chat |
| [KCS](https://library.serviceinnovation.org/KCS/KCS_v6/KCS_v6_Practices_Guide/030/030) (support teams) | use is review: who uses an article fixes or flags it. [States](https://library.serviceinnovation.org/KCS_Practices_Guide_v6/030/040/010/030): in progress, not validated, validated, archived | trust grows from use, not from a review meeting |
| [Guru](https://help.getguru.com/docs/verifying-and-unverifying-cards) | every card has a person who confirms it, and a period. Guru now recommends "does not expire" for most cards | confirm only what matters |
| [Who knows what](https://en.wikipedia.org/wiki/Transactive_memory) (transactive memory) | a team works better when it knows whom to ask | answer with a person, not only with a document |
| Personal files research ([Bergman](https://www.tau.ac.il/education/muse/publications/101.pdf), [book](https://academic.oup.com/mit-press-scholarship-online/book/22884)) | people return to their files by folders, even with good search, and prefer folders to tags | keep a stable place to browse; search alone is not enough |
| [TnT-LLM](https://arxiv.org/abs/2403.12173v1) | a model builds the list of labels from summaries of a sample, then labels the rest | like our category suggestions. They should start from a question, not only from the texts |

## Proposal: a few axes, not a deeper tree <a id="cls-1"></a>

| Axis | Question | Values | Who sets it |
| --- | --- | --- | --- |
| **Sphere** | whose is it? | personal, company, public | the source; a person may change it |
| **Subject** | what is it about? | today's categories | model |
| **Kind** | what sort of knowledge? | decision, how-to, reference, explanation, experience, question, promise | model |
| **State** | can I rely on it? | raw, confirmed, outdated, replaced by … | use and people |
| **Use** | what is it for now? | a project or area | a person; the model suggests |

Names of people, companies and products ([core-4](Core.md#core-4)) and [IDEAs](Idea.md) come on top. Tags stay free.

Rules: each axis has few values; "unknown" is allowed; an axis nobody filters by is removed. Kind can be part of the call that already sets the category, so it should cost little.

## Personal and company <a id="cls-2"></a>

| | Personal | Company |
| --- | --- | --- |
| Goal | remember and think | act the same way, not ask twice |
| Structure | loose, may differ for each person | shared words, few and agreed |
| Most valuable | thoughts, sources, "why I saved this" | decisions, how-to, who is responsible |
| Greatest risk | never looked at again | outdated but trusted |
| Right to change | the owner | a named person for each important thing |
| Leaving | exports everything | knowledge stays, private things go with the person |

For memex:

1. **Sphere decides access, subject never does.** A model must not widen who can see an item. Moving from personal to company is always a person's act.
2. **One item, two views.** A shared item keeps one text, but each person has their own use, stars and importance. The shared subject and state are common.
3. **Promotion, not copying.** "Share as company knowledge": memex proposes a cleaned version without private parts, the person checks it, and it links back to the source for its owner only.
4. **Shared words.** A short list of the company's terms and their synonyms, so that three names for one project give one result.

## Ideas in order of value

1. <a id="cls-3"></a>**Kind of knowledge.** One new axis. "Show decisions about X" is a question today's search cannot answer.
2. <a id="cls-4"></a>**Decisions from chat and mail.** Found by the model, offered with a checkbox: what, why, who, when. A later decision replaces the earlier one, which stays visible. Fits the [timeline](ideas-gbrain.md#gb-1).
3. <a id="cls-5"></a>**State from use.** "This helped" and "this is wrong" on any result. Only much-used items ask a person to confirm them. An item that a newer one contradicts is marked.
4. <a id="cls-6"></a>**Who knows this.** From authors of items the viewer may see: "two people wrote about this". Never reveals that a hidden item exists.
5. <a id="cls-7"></a>**"Why I saved it".** One optional line when saving. It says more about later use than any category.
6. <a id="cls-8"></a>**Asked twice.** A question that returns in chat and has no good answer in memex is a gap: offer to write the answer. This follows KCS: knowledge is written when it is needed.
7. <a id="cls-9"></a>**Split a category that is too big.** memex can already suggest splits. It should say by itself when one category holds more than a third of all items.
8. <a id="cls-10"></a>**Forgetting.** News and notices lose rank with time; decisions and how-to do not. The kind sets the speed.

## Not for us

- A large tree designed in advance. It ages, and each item fits in several places.
- Asking people to fill in fields. Five axes work only if memex fills them.
- Regular review of everything. It is not done in practice; ask only about what is used.
- Scores for people by how much they share.

## Personal first <a id="cls-11"></a>

parf, 2026-12-16: **"focus on personal"**. The company ideas above wait.

For one person the useful question is not "what is this document?" but **"when will I come back to it?"**

| Moment | He comes back to | What memex should show |
| --- | --- | --- |
| **choose** | pick a tool or an option | the alternatives side by side, and what he decided last time |
| **do** | carry out work | steps, open points |
| **look up** | check a fact | the fact itself, and its age |
| **learn** | study a subject | an order to read in |
| **think** | develop his own idea | his earlier notes, and what others wrote since |
| **record** | recall what happened | nothing, unless asked |

### Test, 2026-12-16

The same 199 pages, labelled twice by a small model from the title and the first 900 characters. Cost $0.02, no code changed. parf has not checked the labels.

| Axis | Largest value | Second | Same label in both runs |
| --- | --- | --- | --- |
| Category today | software, 70% | ai, 29% | |
| Kind | reference, 33% | review, 24% | 89% |
| Moment | choose, 34% | do, 30% | 81% |

Without the pages of memex's own plan (136 left), the largest are reference at 43% and choose at 46%. So both axes divide better than the category, but not evenly. "Reference" and "review" are often mixed up: tool pages were put in both.

What it shows about this base:

- **Almost half of it is for choosing** (63 of 136), but **only one page is mainly a decision.** There is much research, and the outcome is seldom a thing of its own.
- **His own thoughts are 7 of 136.** All seven were found correctly by the look of their titles. They are easily lost among the tool pages, and they are the best source of [IDEAs](Idea.md).

### Ideas for personal use, in order

1. <a id="cls-12"></a>**The outcome of a choice.** On a page for choosing, one click: using it, tried, rejected, later, and one line why. Next time memex starts with "you looked at this in November and rejected it because …".
2. <a id="cls-13"></a>**My thoughts apart.** A place with only his own ideas. They are never outranked by saved pages, and new material that touches one is shown there.
3. <a id="cls-14"></a>**Moment as a filter.** Choose, do, look up, learn, think. Set by the model, changed by a click. Kind stays inside, as a help for ranking.
4. <a id="cls-15"></a>**"Why I saved it".** One optional line when saving ([cls-7](#cls-7)). It is the best hint for the moment.
5. <a id="cls-16"></a>**Compare.** From several pages for choosing on one subject, a table of options. Written on request, with sources.
6. <a id="cls-17"></a>**Comes back by itself.** When he saves or searches something, memex shows at most one old item that fits. No daily list of reminders.
7. <a id="cls-18"></a>**Quiet ageing.** "Later" with no movement for half a year goes to the archive, still found by search.

## Questions for parf

- ✅ **cls-q1** Personal or company first? Personal (2026-12-16).
- ❓ **cls-q2** Are the six moments right for you?
- ❓ **cls-q3** For later: who may see decisions found in company chats? Suggestion: only those who were in that chat.
- ❓ **cls-q4** Build the outcome of a choice ([cls-12](#cls-12)) first? Suggestion: yes. It needs no model, and covers the largest group.
