# memex FUTURE: Storage

MVP page: [../Storage.md](../Storage.md). What FUTURE is and the rule it follows: [../FUTURE.md](../FUTURE.md). Item IDs (**storage-N**) are anchors used by the coverage map ([COVERAGE.md.dist](COVERAGE.md.dist)).

Post-MVP scope for the database: more engines, a team server, object storage, attachments and indexes the MVP does not build. The engine for the MVP itself is [№Q45](../QUESTIONS.md#Q45), in the MVP.

## Engines and backends

- <a id="storage-1"></a>**storage-1** ❓ №Q42 Which backends must the layer be able to take later? Options (🌟 = the agent's suggestion, not a decision): PostgreSQL 🌟; MySQL; ClickHouse ("AI-K-DB lists it"); Elasticsearch or another search engine for the text index; a vector store (Qdrant, ChromaDB) for embeddings 🌟; S3-style object storage for large bodies and attachments ("AI-K-DB: `s3_body`") 🌟. Open. Source: components.md №Q42.
- <a id="storage-2"></a>**storage-2** The storage workstream of the original design: "Data storage: ChromaDB, Clickhouse, Elasticsearch" and "large data objects are not kept - offloaded to S3". No decision was recorded for any of them. Related wiki pages: `chromadb`, `qdrant`, `clickhouse`, `elasticsearch-alternatives`. Source: ai-k-db.md task notes, wiki idea page ai-k-db status.
- <a id="storage-3"></a>**storage-3** Object storage for large bodies: the original flag "s3_body — body content offloaded to S3" ([Core.md#core-6](Core.md#core-6)). The agent's note: Agent Bus bigfile holds up to 32 MiB with a TTL. Source: ai-k-db.md task notes, wiki idea page ai-k-db coverage table, [../Storage.md](../Storage.md#not-in-mvp).
- <a id="storage-4"></a>**storage-4** A remote team database. parf: "Local-first: but we'll support remote DB out of the box - just change sqlite to postgre" (decided as [№D17](../DECISIONS.md#D17)). The MVP builds one local database; a second engine and a remote team server come after it. Source: functionality.md parf's notes, [../Storage.md](../Storage.md#not-in-mvp).
- <a id="storage-5"></a>**storage-5** The options of №Q39 that the MVP did not take (the MVP takes "an interface in code", №Q39 in MVP QUESTIONS): a storage **service** where one process owns the database and everything else calls it over bus or HTTP, so components never open the database ⭐; plain SQL through a thin portability layer, same schema on SQLite, PostgreSQL and MySQL. Source: components.md №Q39.
- <a id="storage-6"></a>**storage-6** "SQLite is the first backend": recorded as decided in the older plan ("no component talks to SQLite directly; SQLite is the first backend"), not followed by the MVP and reopened by [№Q45](../QUESTIONS.md#Q45). Kept as a record. Source: the older plan's README.md decided, [../DECISIONS.md not carried over](../DECISIONS.md#not-carried-over).
- <a id="storage-7"></a>**storage-7** A backend test suite that runs against the storage interface only, "so a second backend can pass the same tests" (acceptance of the older task A.2). The MVP keeps the single-layer rule; the second-backend test is for when a second engine exists. Source: the older plan's TODO.md A.2.

## Where the database lives

- <a id="storage-11"></a>**storage-11** №Q5, a record of the options and their reasons. Options as written: "the agent's work folder under `~/.local/state/agent-bus/runner/work/` (sandbox-friendly, outside the wiki, never indexed)" 🌟; "a fixed path such as `~/wiki-data/inbox.db` (easier to open by hand; needs sandbox off or an extra writable bind)" ⭐. parf answered "~/var/ab-wiki", then "~/var/memex/ << db data" ([№D11](../DECISIONS.md#D11)). The agent's note: [№Q102](../RESOLVED.md#Q102) in effect brought back the first option, since the database lives in the runner work directory of `memex/core` (the only writable place in the sandbox), with `~/var/memex` a symlink to it, so the path people use is still parf's. Source: agent-setup.md №Q5.

## Attachments and large content

- <a id="storage-8"></a>**storage-8** ❓ №Q6 residue: where attachments are kept. Options: BLOBs in the database, capped per item ("say 25 MB, the IMAP agent's own limit") 🌟; files in the work folder, path + sha256 in the table; metadata only, fetched from the source on demand. The MVP records name, type, size and hash only. Extracted attachment content is post-MVP (items made from attachments: [Ingest.md#ingest-3](Ingest.md#ingest-3)). Source: agent-setup.md №Q6, [../Storage.md](../Storage.md#not-in-mvp).

## Indexes

- <a id="storage-9"></a>**storage-9** Indexes on custom fields, including indexed field=value combinations ([Core.md#core-8](Core.md#core-8)); EIDs stored as both `name:uk` and `name:` so "all docs having entity" is one query ([Core.md#core-4](Core.md#core-4)). Source: ai-k-db.md task notes.

## Retention

- <a id="storage-10"></a>**storage-10** Retention rules: the MVP keeps everything. The rules and the backup thread of №Q8 are on [Ops.md#ops-8](Ops.md#ops-8). Source: [../Storage.md](../Storage.md#not-in-mvp).
