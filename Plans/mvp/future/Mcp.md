# memex FUTURE: MCP

MVP page: [../Mcp.md](../Mcp.md). What FUTURE is and the rule it follows: [../FUTURE.md](../FUTURE.md). Item IDs (**mcp-N**) are anchors used by the coverage map ([COVERAGE.md.dist](COVERAGE.md.dist)).

Post-MVP scope for the MCP face. The MVP offers a handful of tools on one local endpoint.

## Tools

- <a id="mcp-1"></a>**mcp-1** Admin tools behind roles (older task B.4): `list_sources`, `add_source`, `pause_source`, `poll_source`, `set_allowlist`, `mark_done`, `skip_item`, `reprocess_item`, `delete_item`, `status`, `backup` ("sources, allowlists, done / skip / reprocess / delete, status, backup"). Acceptance as written: "a read-only caller is refused every admin tool; `status` shows every source with cursor and last error." Who may use which (№Q37 suggestion, carried for the API in the MVP): agents `poll`, `mark_done`, `skip_item`, `reprocess_item`; owner only: add / remove a source, allowlists, `delete_item`, `backup` restore. Source: the older plan's TODO.md B.4, the older plan's README.md MCP server, components.md №Q37, [../Mcp.md](../Mcp.md#not-in-mvp).
- <a id="mcp-2"></a>**mcp-2** The full draft tool set of the older plan (the MVP keeps the operations, not these names): ingest path `ingest_note`, `ingest_url`, `ingest_file`, `ingest_item` ("full common row"); queries `list_items` (filters: type, channel, state, author, date), `get_item`, `get_thread`, `get_attachment`, `count_items`, `search_items` (full text); knowledge retrieval `search_knowledge` (items + wiki pages, keyword by default, semantic on request), `similar`, `get_page`, `cite` (path + content hash for a hit). Acceptance of B.2 as written: "each stores one item with channel `mcp`; a repeat of the same URL or content is a no-op". Retrieval over wiki pages: [Search.md#search-6](Search.md#search-6). Source: the older plan's README.md MCP server, the older plan's TODO.md B.

## Transport

- <a id="mcp-3"></a>**mcp-3** №Q26 residue (MVP assumption: one local endpoint served by the memex process): "through Agent Bus: the agent offers its tools on the bus `mcp` ask, clients use the agent-bus MCP plugin (no second server, bus access rules apply; **to verify**: the bus docs I read say an agent answers the `mcp` ask with its tools, not how a client then calls them)"; "its own HTTP MCP endpoint next to the web server (works for clients without the bus)" ⭐; "both: one tool table, two transports"; "stdio MCP launched per client, opening the SQLite file directly". Source: components.md №Q26, [../Mcp.md](../Mcp.md#not-in-mvp).
- <a id="mcp-4"></a>**mcp-4** A remote endpoint for clients on other machines. Source: [../Mcp.md](../Mcp.md#not-in-mvp) (no older source; an MVP-page item).
