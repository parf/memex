# MCP

Subsystem 10 of [the MVP plan](README.md). Decisions (№D…) and hypotheses (№H…): [DECISIONS.md](DECISIONS.md). Words: [Glossary.md](Glossary.md). Data map: [Data.md](Data.md).

## Purpose

The surface for AI clients that speak MCP (Claude Code and others): "deep integration" for AI ([№D16](DECISIONS.md#D16)). A thin layer over the API with no data access of its own.

## MVP slice

Five tools, each built only on client operations ([№D59](DECISIONS.md#D59); calls to the old `memex_*` names still work): mmx_add, mmx_research, mmx_search, mmx_get, mmx_status. `mmx_add` uses `link` or `add`, `mmx_get` also asks for related items, and `mmx_research` on a topic adds it marked for research.

- Results carry where each item came from, and item text is returned as inert text.
- Each AI client has a token of its own ([№H30](DECISIONS.md#H30)). It reads within its scope (by default nothing private, until the admin widens it) and adds. It can never do an admin operation.
- A research request from an AI client becomes a research suggestion for the owner, unless the admin gave that client the right to start research ([№H25](DECISIONS.md#H25)).

## Already have

- Nothing built. The agent-bus plugin already gives bus-connected sessions a way to reach `#memex`, so on this host the MCP surface is a second route, not the only one.

## Data

- **Needs:** a token of its own for each client ([Access.md](Access.md)).
- **Defines:** nothing stored.
- **Settings:** which tools are offered. How clients connect is №Q26; hypothesis: one local endpoint served by the memex process.
- **Secret names:** the client's token, kept in the client's own configuration, never in the repository.

## Interfaces

Outside: MCP. Inside: [Api.md](Api.md) only.

## Depends on

[Api.md](Api.md), [Access.md](Access.md).

## Not in MVP

Kept for later in [future/Mcp.md](future/Mcp.md).

- Admin tools (sources, re-runs, purge).
- A remote endpoint for clients on other machines.
- Offering the tools through the bus's own MCP route (still "to verify" in №Q26).
