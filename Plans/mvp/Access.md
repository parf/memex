# Access

Subsystem 7 of [the MVP plan](README.md). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

Who is asking, and what they may see and do. The product is team first ([№D13](DECISIONS.md#D13)) with sharing levels ([№D20](DECISIONS.md#D20)) and private by default ([№D21](DECISIONS.md#D21)); the MVP has one user but must not build anything that a second user, or an agent that should not see everything, would break.

## MVP slice

Access grows with the surfaces ([№H54](DECISIONS.md#H54)).

**In the skeleton**

- An owner on every item, and a visibility: private, people, group, link or public; in the MVP every item is private ([№H8](DECISIONS.md#H8)).
- The visibility filter inside the single read function of [Storage.md](Storage.md), so no read can go around it.
- One admin token.
- A cheap test that never goes away: an item of a second, test-only user stays hidden from the first.

**With the bus and MCP surfaces** ([№H30](DECISIONS.md#H30))

- Every caller that is not the admin in person is a **principal** of its own: each bus agent by its bus name, each token client by its token. A principal has a role and a **scope**, and the default scope is nothing private. The admin widens a scope on purpose.
- One token per client, with a fixed role:

| Principal | May do |
|---|---|
| the admin (CLI, web session) | everything |
| an AI client over MCP | read within its scope; add a note or a link; a research request from it becomes a research suggestion unless it was given the right to start research ([№H25](DECISIONS.md#H25)) |
| desktop capture | add only; may be given the right to start research |
| a syndication reader | read one syndication feed, nothing else |
| a bus agent | what its role says: add, or read within its scope |
| an upstream agent | deliver to its source, nothing else. On the bus side this is the allow list of its connector agent, which names only that upstream ([Bus.md](Bus.md#access-lists-record-by-record)) |

- **Admin operations need the admin token, which no AI client is ever given**: sources and trust lists, settings, confirming an estimate, giving the right to start research, re-runs beyond one item, widening a scope, reset of a position, purge.
- **Where it is checked:** in [Api.md](Api.md) on every operation (may this principal do this), and in the read function on every result (may this principal see this), before ranking and before anything goes to a model.
- **The web surface asks who you are even locally** ([№H33](DECISIONS.md#H33)). No registration and no sign-in with an outside account.

**Recorded now, enforced later**: who could see a thing upstream (mail recipients, chat membership) is stored with the item ([№H57](DECISIONS.md#H57)).

## Already have

- The access lists of the memex records on Agent Bus, least privilege record by record: [Bus.md](Bus.md#access-lists-record-by-record), [№H63](DECISIONS.md#H63). They decide who may send to and read from an inbox; what a caller may see or do inside memex is decided here.
- mdhouse's users, sessions, groups and grants, which parf wants reused ([№D22](DECISIONS.md#D22)). Not used in the MVP.
- Agent Bus access lists and roles for the bus surface.

## Data

- **Needs:** the caller's bus name and roles from the bus; the token presented by a client.
- **Defines:** users; principals with their roles and scopes; the rule for owner and visibility of every item (ingest writes them at ingest, changes go through here); tokens (kept as hashes); per-user item state (read, unread, starred); the people, group and link structures, empty in the MVP.
- **Settings:** roles, scopes and the right to start research, per principal; which networks may open the web surface.
- **Secret names:** tokens are created by memex and shown once; memex keeps only a cryptographic hash (the one exception to the fast hash of [№D40](DECISIONS.md#D40)). Nothing from outside.

## Interfaces

Called by [Api.md](Api.md) on every operation and by the read function on every read.

## Depends on

[Core.md](Core.md), [Storage.md](Storage.md).

## Not in MVP

Kept for later in [future/Access.md](future/Access.md).

- Registration, sign-in with outside accounts, groups, sharing with people and groups, share links, public items: the whole sharing surface.
- Using the recorded upstream audience to share automatically.
- Reuse of the mdhouse code (№Q68).
- Per-item or per-collection roles (viewer, commenter, editor).
