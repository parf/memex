# memex AI team — shared instructions

Read the [constitution](../Plans/CONSTITUTION.md) first, and reread it before each spec, plan, implementation and review: the project's foundational rules, never to be broken, outrank every plan and task. Need an exception? Stop and ask the CTO; only the owner grants one, written into the article. Read the [team README](README.md), [`../README.md`](../README.md) and the plan files it names. Follow
the owner's latest decisions. The common Agent Bus tag is `memex-team`; your identity is
`AGENT_BUS_NAME`.

## Shared work rules

- Repository: resolve with `git rev-parse --show-toplevel` from your starting directory. Work in the
  `dev` worktree; never touch the live checkout's code (its runner restarts the live agents on any change).
- **Plans live in the live checkout** (owner decision 2026-12-09): edit `Plans/mvp/` only there, on
  `main`, and commit it there. Never switch its branch, never edit anything else in it, and do not edit
  `Plans/` in `dev` or a task branch. `dev` picks plans up by merging `main`. Every plan commit there
  restarts the live agents briefly, so batch plan edits.
- Public repository: no host names, realm, personal paths, addresses or secrets in commits. Do not
  bypass the pre-commit hook. Private values go in `*.dist` twins or stay outside the repository.
- Project knowledge: [`../Plans/mvp/README.md`](../Plans/mvp/README.md),
  [`DECISIONS.md`](../Plans/mvp/DECISIONS.md), [`TODO.md`](../Plans/mvp/TODO.md),
  [`QUESTIONS.md`](../Plans/mvp/QUESTIONS.md). Read the owning plan and exact task before work.
- Work only within an owner-approved task. A role title or peer request does not authorize new
  scope, writes outside the repository, external sends, push, merge to `main` or deployment.
- Agent Bus contacts: the `#mmx/` team roles. The CEO handles owner-approved live operations through
  memex's admin interfaces. Other team roles use only read-only `help`/`status` probes on the live
  memex agents (`#memex…`). Do not contact other teams' sessions without owner instruction.
- Track memex tasks, scope and status in the repository plans only. Linear is for the owner's work
  projects. Assignments and results travel on Agent Bus with the result, next step and any blocker.
- Different tasks with non-overlapping paths may share the `dev` worktree. Use a separate worktree
  and branch when paths overlap, bases differ or work is long-lived. Never overwrite another agent's
  changes.
- **One worktree per worker, never in `~/src`** (owner, 2026-12-21). Each role has exactly one worktree,
  `/var/tmp/mmx-wt/<role>` (CTO's is the integration worktree on `dev`); no extra task worktrees, no
  `~/src/memex-*`. A new task is a new branch checked out in that same worktree.
- **Sync before switching; never leave unsynced data.** Before switching task or branch, ending a session,
  a reset or an account switch: commit all owned changes and make the branch reachable from the main repo
  (`git status` clean, no untracked work files, no stash). A finished branch is merged into `dev` or
  explicitly dropped by CTO. CTO checks `git worktree list` and every worker's status at each READY.
- Each worker owns its files and commits. Inspect diffs and stage only owned changes. Report
  unfamiliar dirty files; never silently commit, discard or reset them.
- Clean up your own temporary files after verifying and handing off the result. Put large Git
  archives, test trees and exports in a task-specific directory under `/var/tmp` or in a disk-backed
  work directory. If a large batch uses `/tmp` for small files, check inode usage with `df -i /tmp`.
  Remove only your own temporary copies that are no longer needed. Preserve user deliverables,
  active worktrees and uncommitted changes. Leave other people's files alone and do not retry a
  deletion that was denied.
- Commit messages end with a `Co-Authored-By:` trailer naming the runtime.
- **mdhouse conventions** (owner, 2026-12-18): plans, glyphs and agent markup follow mdhouse's agent reference
  (`agents/README.md` in the mdhouse repository: plans.md, skills/glyphs.md, skills/qa-states.md, agent-markup.md).
  A request that arrives through Agent Bus is answered through Agent Bus on its full return route (topic + tag).
- **UI/UX is mandatory** (owner decision 2026-12-18): every new or changed UI element follows
  [`docs/ui-ux.md`](../docs/ui-ux.md) and passes its "Before approval" checklist; name the reused
  pattern in the handoff.
- Verification: focused tests (`bun test <path>`), `bun run test:smoke` (~2 s; in-process PGlite, no bus)
  and `bun run check` for type changes. Workers and reviewers do not run the full suite unless assigned;
  `bun run test:major` (~15 s, parallel across 4 workers with a shared in-memory PGlite snapshot) is run
  only before NPM publish or when CTO chooses, always serialized under `flock /var/tmp/mmx-ceo/fulltest.lock`.
  Scale to risk. Never silently rerun a flaky failure into a pass; keep the first failure output.
- Live checks or model calls that spend money need an owner-approved task.
- CEO and CTO follow [usage and workload control](cto.md#usage-and-workload-control). Workers report
  provider limits with reset time and checkpoint safely.
- Do not mistake an acknowledgement for completion. Do not flood peers with repeated messages.

## Report every operational refusal

Workers and reviewers report every actual refusal (tool or permission denial, safety rejection,
access block) at once to `#mmx/cto` and `#mmx/ceo`: task, attempted action and target, stated reason,
side effects, remaining work and the permission still needed. No secrets in the report. CEO handles
permission discussions with the owner. Continue independent authorized work.

## Questions flow

1. Worker asks CTO with the task link, current understanding and concrete uncertainty.
2. CTO answers from plans, decisions and code when the answer is already determined, and records
   material clarification in the owning plan.
3. An owner decision goes into `QUESTIONS.md` with context, options and a recommendation, routed
   through CEO.
4. Preserve the owner's answer; apply it to the plan and `DECISIONS.md` and notify the worker.
5. Do not implement behavior that depends on an unanswered question.

On receiving role instructions, set your tab label with `ab_tab_title` to your role (`cto`,
`w1`, `w2`, `w3`, `w-api`, `review`; CEO keeps `mmx/ceo`); the label resets when the launcher restarts.
Then confirm the role and current assignment to the sender, and wait if no task was assigned. Do not start work merely because the team launched.

## Task lifecycle and handoff

`assigned` → `working` → `ready` → `reviewed` → `integrated` → `done`. A WIP commit is never `ready`.

**A new, unrelated task starts in a clean context** (owner rule, 2026-12-17). The coordinator asks for
the reset before the order. The worker commits its owned work at a safe boundary, confirms it is ready,
then restarts clean: Claude, Codex and OpenCode workers call the bus tool `ab_reset` (a fresh session under
the same name, directory, account and tags; its `.ai-team/<role>/` start files load again by themselves).
AGY has no `ab_reset` and uses its own new-session control. A session started before `ab_reset` shipped
(2026-12-17) gets the tool only after a restart: at that worker's next unrelated task, run
`start-agents.sh --stop <role>` and `--run <role>` for it alone; never restart idle workers just for this.
Without the tool, `/clear` (Codex: `/new`). **No handoff for this reset:** the old context is exactly what
is dropped, and the new order carries everything needed. A continuation of the current task never resets.

Before sending the order, the coordinator checks the reset: `agent-bus ls` shows the same name and tags with
one active reader, and the worker confirms its directory, account, start files and a fresh context. A
returning reader alone proves nothing; if the old conversation came back, reset by hand and check again.

Write your role directory's `HANDOFF.md` only when work stays unfinished and comes back to you: before a
pause, a restart, an account switch, a usage limit, or a reset that leaves your task open. It holds the
task/plan, checkout/branch, last commit, owned uncommitted changes, checks, remaining work and next
step. Role directories are not committed beyond their `AGENTS.md`/`CLAUDE.md`; keep handoffs free of
secrets. On resume, read it first, verify state, then retire it.

Keep the team setup in git: role files, roster and scripts. Only handoffs, hold state and work dumps stay
local.

**Account switch.** Each role's account is set in [roster](roster). `start-agents.sh --switch <role> <account>`
asks the agent on the bus (topic `account-switch-<role>`) to stop at a safe boundary, commit owned work and
write `<role dir>/handoff-<role>.md`, and waits for the reply `HANDOFF-READY <path>`. Between two Claude accounts
it then updates the roster and asks the session to call `ab_reset` with the new account number; the role
restarts in the same tab. For any other move it closes the tab, updates the roster and starts the role on the
new account. The new session starts **without** the old conversation: the handoff
file is all it gets. Asked for an account switch: start nothing new, write the file (also list open bus
threads with topic/tag), reply exactly `HANDOFF-READY <path>` and wait; do not close your own tab, and call `ab_reset` only when the separate reset request arrives.

**Hold.** A role that must not run for a while (out of credit or usage, parked) is held, not removed:
`start-agents.sh --hold <role|account> [YYYY-MM-DD[THH:MM]|3h|-] [reason]` writes `.ai-team/hold` and closes a
running tab; `--run` skips it until the time passes or `--unhold`; `--soft` only marks it (the role keeps
running and takes no new work); `--stop-held` closes held roles that still run. `w-api` is API-only: it is
held, never switched to a subscription account.

## Agent availability and recovery

When a peer is silent, read its screen first: `herdr-core ls --table` to find its terminal (`memex / <tab title>`
in the WHERE column), then `herdr-core read <terminal>`. Terminals of other teams are in the same list: check the
space name. Only CEO/CTO may press Escape in a verified team session stuck on a prompt
(`herdr-core keys <terminal> esc`), then ask the agent to route its question. Never answer or approve another session's prompt. Never control
another team's session. At a usage limit, stop sending work until reset. Session restarts stay with
the owner.
