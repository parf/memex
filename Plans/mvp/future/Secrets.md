# memex FUTURE: Secrets

MVP page: [../Secrets.md](../Secrets.md). What FUTURE is and the rule it follows: [../FUTURE.md](../FUTURE.md). Item IDs (**secrets-N**) are anchors used by the coverage map ([COVERAGE.md.dist](COVERAGE.md.dist)).

Post-MVP scope for credentials. This page names no value and no part of one. parf: "мы еще про secrets забыли !!! которые уже есть" ([№D8](../DECISIONS.md#D8)). The older plans say little about secrets; most items below come from the MVP page's own "Not in MVP" list and are marked so.

## Credentials memex holds itself

- <a id="secrets-1"></a>**secrets-1** A place for credentials that memex's own connectors hold, once a connector talks to a service directly ([№Q95](../QUESTIONS.md#Q95), in the MVP "Tomorrow" bucket). Older hints: Linear / Asana "tokens in its bus Secret (needs outside network for this agent)" (№Q22); the SQL source description names an environment variable, `dsn_env`, "connection string from the environment, never in the file" ([Connectors.md#conn-7](Connectors.md#conn-7)). Source: components.md №Q22, functionality.md file-system and SQL sources, [../Secrets.md](../Secrets.md#not-in-mvp).
- <a id="secrets-2"></a>**secrets-2** Secrets entered in the web form: "Secrets (passwords, tokens, connection strings) are entered once and stored outside the description; the page never shows them again" (web idea, agent's). In the MVP the form asks for none. Source: web.md sources and import.

## Protection

- <a id="secrets-3"></a>**secrets-3** Encrypting stored secrets and backups; a keyring. Source: [../Secrets.md](../Secrets.md#not-in-mvp) (MVP-page item).
- <a id="secrets-4"></a>**secrets-4** A thorough secret scanner. The MVP builds a simple scan before storing: secret-shaped strings (key formats, "password:" lines, private-key blocks) produce a masked derived text for models, search and display, the original is never changed, and an item with a real hit is held back for the admin ([../Ingest.md](../Ingest.md) step 3, [№H35](../DECISIONS.md#H35), [№H51](../DECISIONS.md#H51), [№M3](../TODO.md#M3)). What stays for later is a scanner beyond those simple patterns; secret-pattern scanning is also a candidate for a reusable Agent Bus agent ([№H60](../DECISIONS.md#H60)). Source: [../Secrets.md](../Secrets.md#not-in-mvp) (MVP-page item).
- <a id="secrets-5"></a>**secrets-5** Rotation reminders and expiry dates inside memex (the wiki's catalog holds them today). Source: [../Secrets.md](../Secrets.md#not-in-mvp) (MVP-page item).
- <a id="secrets-6"></a>**secrets-6** Purging copies on the bus side and in old backups on demand. The MVP's purge removes an item everywhere memex keeps it; "Backups keep it until they age out; copies on the bus side are outside memex's reach". Source: [../Secrets.md](../Secrets.md#not-in-mvp) (MVP-page item).
