# memex FUTURE: API

MVP page: [../Api.md](../Api.md). What FUTURE is and the rule it follows: [../FUTURE.md](../FUTURE.md). Item IDs (**api-N**) are anchors used by the coverage map ([COVERAGE.md.dist](COVERAGE.md.dist)).

Post-MVP scope for the one door every face uses.

## Published API and more transports

- <a id="api-1"></a>**api-1** A published, versioned API for outside developers. Source: [../Api.md](../Api.md#not-in-mvp) (no older source; an MVP-page item).
- <a id="api-2"></a>**api-2** The API kinds of the original design: "APIs: web, socket, MCP, grpc, ..., more connectors to come" (April: "APIs - web/socket/mcp"); workstream "APIs: MCP, JSON POST, others as needed". The agent's gap note: "gRPC". The older subsystem table named the API "the one service API (HTTP / JSON)". Source: ai-k-db.md task notes, subsystems.md proposed.
- <a id="api-3"></a>**api-3** Live updates pushed to clients. Web idea: "Live updates: new items and changes appear without reloading"; agent note in №Q45 on PostgreSQL: "`LISTEN / NOTIFY` for live updates to the UI". Source: [../Api.md](../Api.md#not-in-mvp), web.md across all pages, functionality.md №Q45.

## Operations the MVP does not offer

- <a id="api-4"></a>**api-4** Sharing operations, and user and group management. Original: "User/Group Management: auth service; add / assign-to-group / remove / revoke-access". Model and questions: [Access.md](Access.md). Source: [../Api.md](../Api.md#not-in-mvp), ai-k-db.md task notes.
- <a id="api-5"></a>**api-5** "Knowledge Database CRUD" as an API of its own (original design); the MVP offers hand in, find, mark and archive, not general update and delete of items. Source: ai-k-db.md task notes.
- <a id="api-6"></a>**api-6** A Channels API: "Channels API: CRUD; channel options management; user <> channel access" (original design). The MVP has connector operations (list, add, test, pause, resume, run now, state); per-user channel access is post-MVP. Source: ai-k-db.md task notes.
