# memex MVP: DONE

Finished outcomes of [TODO.md](TODO.md), with the same IDs, a short result and the evidence. IDs are never reused ([№H19](DECISIONS.md#H19)).

## 2026-12-09

- [x] M25 Document Memex Web functionality and pages <a id="M25"></a>
  - Write two short Markdown documents in `Plans/mvp/`.
    - **Web Functionality** is a hierarchical bullet list of what Memex Web should support. Cover Browse Documents, New Document Entry through ingest (submit a document or a research request), Config (edit the predefined categories in YAML), and Users and Groups.
    - **Web Pages** lists the page URLs. Give each a short description and a few bullets describing the content and actions on that page. Mark proposed URLs as planned.
  - Check both lists against the current web implementation. Use ✅ for what already exists and an unchecked checkbox for what remains. Keep the documents focused on functionality and page contents, with no visual design or layouts.
  - References: [Web plan](Web.md) and [current web routes](../../src/web/ui.ts).
  > 💬👾 2026-12-09 → done: [WebFunctionality.md](WebFunctionality.md) and [WebPages.md](WebPages.md), checked against `src/web/ui.ts` at dev ac09209. Categories are fixed in code (`DEFAULT_LABELS`), and users and tokens exist in the API and CLI only. Groups do not exist in any layer.

## 2026-12-02

- [x] M21 The older plans are archived only after FUTURE holds everything <a id="M21"></a>
  - Builds: nothing in memex. The order parf set ([№D32](DECISIONS.md#D32)): first the harvest of everything non-MVP from `Plans/memex/` and `Plans/brainstorm/` into `Plans/FUTURE/`, one page per subsystem with this folder's file names; then a check that nothing was lost; only then the archiving of the two older folders
  - Includes: pointers from the older plans to this folder and to FUTURE. Also here, because it is housekeeping and not a question for parf: whether and when this plan moves into the public repository (was [№Q94](QUESTIONS.md#later); [№H17](DECISIONS.md#H17)); before any such move, host names, mailbox names and secret locations are taken out of the pages
  - Acceptance: a checklist of every idea, decision and question of the older plans, each line pointing to its place in `Plans/MVP/` or `Plans/FUTURE/`, with no line left empty; the check was made by someone other than the author of the harvest; parf has said "archive"; nothing was archived before all three
  - Depends: the FUTURE harvest
  - Home: [README.md](README.md#around-this-plan)
  > 💬👾 2026-12-02 → done: an independent read-only check (source → target, all old files incl. HANDOFF) found gaps; they were copied into FUTURE/MVP; parf: "4 - да" / "перенеси данные - в новую базу"; `Plans/memex/` and `Plans/brainstorm/` are archived **in place** (banner on every file, so the 551 links keep working). The public-repository move (№H17) is not done and stays open.
  > 💬👾 2026-12-02 → №H17 carried out: the plan was copied into this repository as `Plans/mvp/` (FUTURE as [FUTURE.md](FUTURE.md) and [future/](future/), the spike evidence in [reports/](reports/m0-evidence-20261202.md.dist)); host names, mailbox names and secret locations were taken out of the public pages and kept in the git-ignored `Deploy.md` ([template](Deploy.md.dist)). Marking the wiki copy as moved, and keeping a copy of the git-ignored files there, is the wiki session's step.
