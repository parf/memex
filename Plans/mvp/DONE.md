# memex MVP: DONE

Finished outcomes of [TODO.md](TODO.md), with the same IDs, a short result and the evidence. IDs are never reused ([№H19](DECISIONS.md#H19)).

## 2026-12-09

- [x] M9.2 AI Research Assistant: research on a link <a id="M9.2"></a>
  - Builds: a research run from request to report, with its references given to ingest through the internal research connector; link-based first ([№H52](DECISIONS.md#H52))
  - Includes: "research this" from every surface that exists (the later surfaces repeat the case in their own outcomes), starting a run or leaving a suggestion according to the caller's right; confirming a suggestion; reserve and caps per run; a repeated request as a new run; research on a bare topic only if №M0 showed a way to search ([№Q98](RESOLVED.md#Q98)), otherwise the request is stored and says why it cannot run
  - Acceptance: a link marked for research ends with a report whose claims each cite a reference ([№H46](DECISIONS.md#H46)), each reference stored as an item with the request's owner, visibility, trust and model setting; the run fetched only addresses it was given, or links found on those pages that the model picked by exact quote within the reference cap ([№H39](DECISIONS.md#H39), [№D51](DECISIONS.md#D51)): an address that appears only in page text or a model answer causes no fetch, and no fetched address carries private text; the report also cites the related items memex holds (`memex:item/N`) that the request's owner may see; a bare topic is researched through an online model, with the same personal knowledge; a run sees only what the request's owner may see; a run that reaches its cap stops and says so; the cost of each run is shown and equals the sum of its usage entries; nothing a run stored started another run
  - Depends: №M9.1, №M8, №M10, №M18; [№Q88](RESOLVED.md#Q88), [№Q97](RESOLVED.md#Q97), [№Q98](RESOLVED.md#Q98), №Q14
  - Home: [Research.md](Research.md)
  > 💬👾 2026-12-09 → done on dev 9f3f969 (CTO): link research, bare topics through the online model, model-picked links and personal knowledge ([№D51](DECISIONS.md#D51)); run cost shown in the `runs` operation, the web and the CLI (d2a8ec9). D51 work reviewed by `#mx/review` (approve, 60a70a8). Checks on 9f3f969: `bun test` 112 pass, 0 fail; `tsc` clean. Link research was deployed and ran live on 2026-12-02; the D51 changes are not deployed yet (owner GO). Follow-up: picked-link provenance and the writer's instruction on the report (W3).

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
