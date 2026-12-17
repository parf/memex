# memex AI development team

The AI team is the development model for memex. It uses the `memex-team` Agent Bus tag and the `#mx/`
name prefix. Start/status script: [start-agents.sh](start-agents.sh). Names and descriptions identify
sessions; each agent also needs these role instructions in its working context.

## Roles

Role instructions: [CEO](ceo.md), [CTO](cto.md), [W1](w1.md), [W2](w2.md), [W3](w3.md),
[W-API](w-api.md), [Review](review.md), [Astra](astra.md). Every role follows [shared instructions](common.md).

Each role's account is set in [roster](roster); `start-agents.sh -r` shows it with usage and holds.

| Agent | Responsibility |
|---|---|
| `#mx/ceo` | Owner contact, product goals, priorities, decisions and progress reporting. Handles simple tasks directly; delegates larger technical work to CTO. |
| `#mx/cto` | Technical direction, work split, worker assignments, acceptance and review coordination. Keeps plans synchronized with actual work. |
| `#mx/w1` | Implementation worker. |
| `#mx/w2` | Implementation worker. |
| `#mx/w3` | Implementation worker. |
| `#mx/w4` | Implementation worker. |
| `#mx/w5` | Implementation worker. |
| `#mx/w-api` | Implementation worker on OpenCode with the Claude Platform API: paid credit, for well-scoped tasks. |
| `#mx/review` | Independent read-only review of a specified revision, on OpenCode with the GLM coding plan. |
| `#mx/astra` | Makes text easy to read; text only, no files. Codex on `gpt-6.3-astra`. |

Accounts follow the shared usage policy in [cto.md](cto.md#usage-and-workload-control). GLM is used for review only, never for implementation. `claude-api` is paid per token from a shared monthly credit,
outside the subscription weights: CTO gives it bounded, well-specified tasks, mainly when subscription
capacity is short or a task is urgent. Workers have no fixed domain; CTO assigns by context and
account capacity.

## The repository and the live service

- Development happens in the `dev` worktree (branch `dev`). The live checkout runs the memex agents;
  its runner restarts them on any change there. Never edit, build or test code in the live checkout.
- Plans are the exception: `Plans/mvp/` is edited and committed only in the live checkout, on `main`,
  without switching its branch ([common rules](common.md#shared-work-rules)). `dev` merges `main` to
  pick them up and does not edit `Plans/`.
- memex is a public repository. Commits carry no host names, realm, personal paths, mail addresses
  or secrets; the pre-commit hook `scripts/check-private.sh` enforces it. Private settings live in
  `*.dist` twins or outside the repository.
- Pushing, merging to `main` and deploying to the live checkout need an owner GO through CEO.

## Task assignment and continuity

Each agent starts in its own directory: [ceo/](ceo/AGENTS.md), [cto/](cto/AGENTS.md),
[w1/](w1/AGENTS.md), [w2/](w2/AGENTS.md), [w3/](w3/AGENTS.md), [w-api/](w-api/AGENTS.md),
[review/](review/AGENTS.md), [astra/](astra/AGENTS.md).
These are persistent context/memory homes, not implementation worktrees. Claude roles also have a
`CLAUDE.md` entry point.

- Simple tasks need not pass through every role: CEO or CTO can do them directly within the
  authorized scope.
- CTO assigns substantial tasks with a task/plan link, owner, scope/paths, acceptance, base/target
  and dependencies. Prefer consecutive tasks from one plan for the same worker.
- Workers report implementation, checks, exact revision, remaining gaps and blockers. Review findings
  return to the author; CTO owns integration into `dev`.
- Each worker owns its file changes and commits. Stage only owned paths/hunks; preserve other agents'
  changes.
- Access and tokens, secrets handling, filesystem writes, Agent Bus control, storage schema and
  migrations, destructive behavior, model spend and substantial architecture changes require
  independent review before integration.

## Plan accountability

The project index is [`../Plans/mvp/TODO.md`](../Plans/mvp/TODO.md); decisions live in
[`DECISIONS.md`](../Plans/mvp/DECISIONS.md), open questions in [`QUESTIONS.md`](../Plans/mvp/QUESTIONS.md),
finished work in [`DONE.md`](../Plans/mvp/DONE.md). CTO is the single owner of checkpoint status: a
checkpoint is done only after integration and passing checks on the resulting `dev` HEAD. Unfinished
work must not exist only in private agent context.

CTO also owns [usage and workload control](cto.md#usage-and-workload-control).

## Start and status

```bash
.ai-team/start-agents.sh                 # help, roster and status only
.ai-team/start-agents.sh -r              # roster only: each role's account, its usage and state
.ai-team/start-agents.sh --run           # open tabs for missing roles (held roles are skipped)
.ai-team/start-agents.sh --run w1        # open only w1's tab, if missing
.ai-team/start-agents.sh --run --as w2=<account>  # this run only: w2 on another account, roster unchanged
.ai-team/start-agents.sh --switch w2 <account>    # for good: handoff, close, roster, restart there
.ai-team/start-agents.sh --roles         # tell active roles to re-read their instructions
.ai-team/start-agents.sh --stop          # close the team's windows except ceo's
.ai-team/start-agents.sh --stop w2 --dry-run      # show what would close; change nothing
.ai-team/start-agents.sh --hold w2 3h "reason"    # --run skips w2 for 3 hours (or a date, or - = until --unhold)
.ai-team/start-agents.sh --hold <account>         # hold an account: every role on it
.ai-team/start-agents.sh --hold w2 --soft         # mark only; --stop-held closes held roles that still run
.ai-team/start-agents.sh --unhold w2
.ai-team/start-agents.sh --run --fresh      # start missing roles in new sessions (like /clear)
.ai-team/start-agents.sh --hold-full     # soft-hold workers whose account's week is at its cap (P X)
```

Each role's account is named once, in [roster](roster) (role · account · tab title · description; its
order is the start order). The launcher, the `AB_ACCOUNT` environment variable and the description's
", account X" come from it. Holds are temporary state in `.ai-team/hold` (untracked): role or account,
until, reason. Roster usage comes from `~/bin/ai-usage -c` when it is installed; without it the usage
columns stay blank. Every started session is told to read its role and then its `HANDOFF.md`, if any.

The script never invokes raw `codex`, `claude` or `opencode`; identity, resume and Agent Bus
integration go through the `ab-*` launchers. Kitty with remote control is required.
