# Constitution history

Earlier wordings and the Sync Impact Report of each amendment of [../CONSTITUTION.md](../CONSTITUTION.md).

## 1.3.0 · 2026-12-18 · shared CEO decision (ceo channel, #claude/ab-main, at parf's request)

- **Change:** exceptions — boundary first, exception last; only an equivalent clarification that does not
  reduce coverage is allowed without a decision; any narrowing needs the owner's decision linked from the
  article; coverage checked against every implementing place in the code; each exception has a test that fails
  when it is switched off; a temporary one has a closing condition.
- **Sync Impact Report:** `.ai-team/review.md` — check coverage in code, the exception's test and closing
  condition. No exception exists yet.

## 1.2.0 · 2026-12-18 · parf, through #md/ceo

- **Change:** the five-point "CONSTITUTION = LAW" clause at the top (conform; existing code is no excuse;
  exceptions only in the article with a 📌 decision; no change of meaning under the guise of a clarification;
  every breach blocks release); the team answers for its own constitution. Synced with mdhouse 17b1c18.
- **Sync Impact Report:** `.ai-team/review.md` — "existing behavior" is not a defense; a wording change that
  shifts meaning is a FAIL; `.ai-team/common.md` unchanged in substance.

## 1.1.0 · 2026-12-18 · parf, through #md/ceo

- **Change:** exceptions take effect only when written in the article itself (scope, condition, decision
  link); a DECISIONS.md entry alone is not enough. Added the check, approval and escalation order, and expiry
  to this file. Replaces 1.0.0's "there is no exception by argument". Synced with mdhouse (its 7d89421,
  agents/plans.md and skills/review-checklist.md).
- **Sync Impact Report:** `.ai-team/review.md` — the reviewer checks scope and link, a deviation without an
  applicable exception is a FAIL; `.ai-team/common.md` — a worker needing an exception stops and asks the CTO.
  No exception exists yet.

## 1.0.0 · 2026-12-18 · ratified by parf

- **Change:** first version. Article 1 (one document — one subject, №D77) asked by parf; articles 2–8
  proposed by the CEO and adopted by parf ("да — правильно"). Earlier drafts the same day also held the
  UI/UX rules and "no cost screen" as articles; parf's definition ("foundational rules that must never be
  broken") moved them out to binding decisions (№D75, №D74). The file moved from `Plans/mvp/` to `Plans/`
  (project level, not a feature plan).
- **Sync Impact Report:**
  - Agent instructions: `.ai-team/common.md` (read first; reread before spec, plan, implementation and
    review), `.ai-team/review.md` (a breach is a FAIL citing the article) — updated.
  - Plans: `Plans/mvp/README.md` links it — updated. №M52 tag-cleanup keeps previous tags with `--undo`
    (art. 4), never changes a person's own tags (art. 7), golden before/after (art. 8); №M53 fork notes and
    questions cite sources (art. 3), mixed reports archived and linked, never deleted (art. 4, 7) — updated
    by the CTO.
  - Checks: none automated yet.
