# Web

Subsystem 12 of [the MVP plan](README.md). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

The surface for people in a browser. The full idea list was the brainstorm thread `web.md` (removed from the owner's wiki on 2026-12-09; in the owner's backup); the MVP takes the few screens that make the journeys visible and that parf named himself.

The chosen design system is Tabler. [№D50](DECISIONS.md#D50)

The UX refresh and missing web features follow the Web Research work. [№M26](DONE.md#M26) What exists and what remains: [WebFunctionality.md](WebFunctionality.md) and [WebPages.md](WebPages.md).

The licensed Tabler bundle for local development lives in `.local/tabler/` at the checkout root. That directory is gitignored. Check the license for each product before including its assets in a public build. [Tabler licenses](https://tabler.io/license)

## MVP slice

Seven screens (proposed names):

- **Feed**: the stream of items with fast filters by source, category, importance, and read, unread, starred ([№D26](DECISIONS.md#D26)); reports and research suggestions can be filtered too.
- **Search**: one box, the same filters.
- **Item**: AI title and summary, the body, where it came from, the original one click away, related items, duplicates; for a research request, its run (state, references, cost) and the report with its claim-by-claim references.
- **Add**: paste a link or a text; a switch "research this".
- **To confirm**: research suggestions; estimates (a new folder, a backlog, a re-run); parked jobs; items held back by the secret scan.
- **Sources**: the sources with their state, and a short **add-a-source form** with a test step ([№D27](DECISIONS.md#D27)). The form asks "external models allowed?" explicitly, with the default from [№H34](DECISIONS.md#H34), and "research requests accepted?". Secret values are never shown; in the MVP the form asks for none ([№H3](DECISIONS.md#H3)).
- **Status**: arrivals, queue lengths, parked jobs, spending and cost per item, each source's "external models allowed" answer, the last backup check.

The Feed and Item screens come first; the others follow ([TODO.md](TODO.md)).

Reachable locally and over Tailscale only ([№H14](DECISIONS.md#H14)), and even there only with a token or session; every request is checked for the expected host and origin, and every write carries a one-time form token ([№H33](DECISIONS.md#H33)). Item content is shown as inert text: no remote content, no script.

## Already have

- mdhouse (TypeScript) with its Agent Bus panel, search and access code, as a model and a possible source of code (№Q30, №Q31).
- The public project site `memex.work`, which is not this web surface (see [Ops.md](Ops.md)).

## Data

- **Needs:** everything through the API.
- **Defines:** nothing stored on the server; the session and view choices in the browser.
- **Settings:** none of its own: where it listens belongs to [Api.md](Api.md), which networks may open it to [Access.md](Access.md).
- **Secret names:** none.

## Interfaces

Outside: the browser. Inside: [Api.md](Api.md) only.

## Depends on

[Api.md](Api.md), [Access.md](Access.md).

## Not in MVP

Kept for later in [future/Web.md](future/Web.md).

- The AI panel and its one-click actions; chat about an item or a research run.
- Collections, entity pages, a graph view, duplicate review.
- People, groups and sharing screens; sign-in.
- Phone layout as an installable app; live updates; model and ranking settings screens.
